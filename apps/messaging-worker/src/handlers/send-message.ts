import type {
  DeliveryIncompleteDetails,
  DeviceListEntry,
  DeviceListMismatchDetails,
  SendMessageResponse,
  SentEnvelope,
} from "@saas/contracts/messaging";
import { MESSAGING_ERROR_CODES } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { conversationPublicId, devicePublicId } from "../ids.js";
import { deliverEnvelope } from "../mailbox-client.js";
import { MAX_SEND_BODY_BYTES, readJsonBody, validateSendMessage } from "../validation.js";
import { bodyError, conversationError, mailboxMissing, unavailable } from "./shared.js";

/**
 * POST /v1/organizations/{org}/conversations/{cnv}/messages
 *
 * The server's whole part in a message: check who is asking, check the
 * envelopes cover exactly the devices they must, and hand each envelope to
 * its device's Mailbox. It never sees plaintext and never stores an envelope
 * itself.
 *
 * ORDER OF WORK, and why it is this order:
 *
 *   1. validate the body (shape, sizes, canonical base64). No I/O.
 *   2. the caller is a member of the workspace.
 *   3. ONE D1 batch reads the conversation, its current members and every
 *      active device of those members: one consistent snapshot.
 *   4. the caller is a current member of the conversation (else 404) and
 *      `senderDeviceId` is one of their own active devices (else 403).
 *   5. each other member is still a member of the workspace. Someone removed
 *      from the workspace has no devices as far as this send goes.
 *   6. the envelopes name EXACTLY the devices that leaves, minus the sending
 *      device. If not: 409 with the list, and nothing has been written.
 *   7. only now is any Mailbox called. Nothing above this line writes.
 *
 * BETWEEN 6 AND 7 the world can move, because D1 and the Mailboxes share no
 * transaction:
 *   - a device REVOKED in that window refuses the envelope itself (its
 *     Mailbox is closed for good by the revocation); the send still succeeds
 *     for everyone else and names the device in `dropped`;
 *   - a device REGISTERED in that window gets nothing from this send: the
 *     sender had no session with it and encrypted nothing for it. The next
 *     send answers 409 until the sender includes it. This is the same
 *     behaviour as Signal's server.
 *
 * NO LOG LINE here mentions an envelope, and no audit event records a send.
 */
export async function handleSendMessage(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request, MAX_SEND_BODY_BYTES);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateSendMessage(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const input = valid.value;

  if (mailboxMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const me = actor.subjectId;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  let context;
  try {
    const loaded = await createConversationRepository(executor).loadSendContext(orgId, conversationId);
    if (!loaded.ok) return conversationError(loaded.error, requestId);
    context = loaded.value;
  } finally {
    await executor.dispose();
  }

  if (!context.members.some((member) => member.userId === me)) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  const senderDevice = context.devices.find(
    (device) => device.id === input.senderDeviceId && device.userId === me,
  );
  if (!senderDevice) {
    return errorResponse(
      MESSAGING_ERROR_CODES.SENDER_DEVICE_INVALID,
      "senderDeviceId is not one of your active devices in this workspace.",
      403,
      requestId,
    );
  }

  // The caller's own membership was just established by authorizeMember.
  const others = context.members.map((member) => member.userId).filter((userId) => userId !== me);
  const activeOthers = await activeMembersAmong(env, others, orgId, requestId);
  // Not knowing is not "no": guessing either way would change who this
  // message is encrypted to. The client retries.
  if (!activeOthers) return unavailable(requestId);

  const expected: DeviceListEntry[] = [];
  const expectedIds = new Set<string>();
  for (const device of context.devices) {
    if (device.id === input.senderDeviceId) continue;
    if (device.userId !== me && !activeOthers.has(device.userId)) continue;
    expected.push({
      userId: device.userId,
      deviceId: devicePublicId(device.id),
      deviceNumber: device.deviceNumber,
    });
    expectedIds.add(device.id);
  }

  const supplied = new Set(input.envelopes.map((envelope) => envelope.deviceId));
  const missing = [...expectedIds].filter((id) => !supplied.has(id));
  const extra = [...supplied].filter((id) => !expectedIds.has(id));
  if (missing.length > 0 || extra.length > 0) {
    const details: DeviceListMismatchDetails = {
      devices: expected,
      missing: missing.map(devicePublicId),
      extra: extra.map(devicePublicId),
    };
    return errorResponse(
      MESSAGING_ERROR_CODES.DEVICE_LIST_MISMATCH,
      "The envelopes do not match the conversation's devices. Nothing was stored. Encrypt for exactly the devices listed and send again.",
      409,
      requestId,
      { ...details },
    );
  }

  // ── Delivery. Everything above was a read. ──
  const sentAt = Date.now();
  const outcomes = await Promise.all(
    input.envelopes.map((envelope) =>
      deliverEnvelope(env, orgId, envelope.deviceId, {
        conversationId: conversationPublicId(conversationId),
        senderUserId: me,
        senderDeviceId: devicePublicId(input.senderDeviceId),
        senderDeviceNumber: senderDevice.deviceNumber,
        type: envelope.type,
        ciphertext: envelope.ciphertext,
        sentAt,
        ephemeral: input.ephemeral,
      }),
    ),
  );

  const stored: SentEnvelope[] = [];
  const dropped: string[] = [];
  const failed: string[] = [];
  outcomes.forEach((outcome, index) => {
    const deviceId = devicePublicId(input.envelopes[index]!.deviceId);
    if (outcome.outcome === "stored") stored.push({ deviceId, id: outcome.id });
    else if (outcome.outcome === "revoked") dropped.push(deviceId);
    else if (outcome.outcome === "failed") failed.push(deviceId);
  });

  // An ephemeral envelope that could not be offered is simply gone: that is
  // what ephemeral means. A stored one that could not be stored is a message
  // someone will not get, and the sender has to know.
  if (failed.length > 0 && !input.ephemeral) {
    const details: DeliveryIncompleteDetails = { delivered: stored, failed };
    return errorResponse(
      MESSAGING_ERROR_CODES.DELIVERY_INCOMPLETE,
      "Some devices' mailboxes could not be reached. Send again: a device that already has this message ignores the repeat.",
      502,
      requestId,
      { ...details },
    );
  }

  // The answer never says whether a recipient's socket was open: that would
  // be presence, and the server has none to give.
  const body: SendMessageResponse = { sentAt: new Date(sentAt).toISOString(), envelopes: stored, dropped };
  return successResponse(body, requestId, 201);
}
