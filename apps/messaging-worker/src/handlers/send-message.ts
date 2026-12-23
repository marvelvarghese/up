import { emitMetric } from "../metrics.js";
import type {
  DeliveryIncompleteDetails,
  DeviceListEntry,
  DeviceListMismatchDetails,
  SendMessageResponse,
  SentEnvelope,
} from "@saas/contracts/messaging";
import { MESSAGING_ERROR_CODES } from "@saas/contracts/messaging";
import { parseIdempotencyKey } from "@saas/contracts/idempotency";
import { createTimings } from "@saas/contracts/timing";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { conversationPublicId, devicePublicId } from "../ids.js";
import { deliverEnvelope, type Delivery } from "../mailbox-client.js";
import { isPushConfigured, notifyOfflineDevices } from "../vapid.js";
import { isApnsConfigured, isFcmConfigured, notifyNativeDevices } from "../native-push.js";
import { MAX_SEND_BODY_BYTES, readJsonBody, validateSendMessage } from "../validation.js";
import { bodyError, conversationError, mailboxMissing, unavailable } from "./shared.js";
import { withoutMuted } from "./mutes.js";
import { blockersAmong, unreadableEnvelopeId } from "./blocks.js";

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
 *      (`ownDevicesOnly`, up-flow FL-1: exactly the caller's own other
 *      devices instead, and no push follows.)
 *      (`call`, up-calls CL-4: the same devices as any send; what changes is
 *      the push that follows, see below.)
 *   7. only now is any Mailbox called. Nothing above this line writes.
 *      In a DIRECT conversation, a recipient who has blocked the sender
 *      (up-safety SF-1) gets nothing: their devices' envelopes are not handed
 *      to any Mailbox and no push follows. The answer is the one a delivered
 *      send gets, so the sender is not told; no receipt will ever come back.
 *      Groups are not filtered here: a blocker's own device collapses a
 *      blocked member's group messages.
 *
 * LATENCY (UP-11). Steps 2 and 3 to 5 are reads that do not depend on each
 * other, so they run AT THE SAME TIME: the workspace check (membership-worker,
 * then policy-worker) beside the D1 snapshot followed by the active-member
 * check. The order of the ANSWERS is unchanged: a caller who fails step 2 gets
 * that refusal whatever the reads found, and no Mailbox is called before every
 * check has passed. Each phase is reported in `Server-Timing` (msg_*).
 *
 * REPEATS. The request's Idempotency-Key goes to every Mailbox with its copy
 * (as `sendKey`, scoped to the sending device). A Mailbox that has seen the
 * key answers the first copy's id and stores nothing, so a send repeated after
 * a lost answer delivers once. The edge keeps no idempotency record for this
 * route: its KV read and write cost ~0.8 s on every send.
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
  ctx?: ExecutionContext,
): Promise<Response> {
  const parsed = await readJsonBody(request, MAX_SEND_BODY_BYTES);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateSendMessage(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const input = valid.value;

  if (mailboxMissing(env)) return unavailable(requestId);
  const me = actor.subjectId;
  const timings = createTimings();
  const timed = (response: Response): Response => {
    const header = timings.header();
    if (header) response.headers.set("Server-Timing", header);
    return response;
  };

  // The reads, side by side (see LATENCY above). Nothing here writes.
  const authorizing = timings.measure("msg_authz", () => authorizeMember(env, actor, orgId, requestId));
  const reading = (async () => {
    const executor = createSqlExecutor(env.PLATFORM_DB!);
    let loaded;
    try {
      loaded = await timings.measure("msg_load", () =>
        createConversationRepository(executor).loadSendContext(orgId, conversationId),
      );
    } finally {
      await executor.dispose();
    }
    if (!loaded.ok || !loaded.value.members.some((member) => member.userId === me)) {
      return { loaded, activeOthers: null, blockers: null };
    }
    const others = loaded.value.members.map((member) => member.userId).filter((userId) => userId !== me);
    // SF-1: who among them has blocked the sender. Only a direct conversation is filtered, so only it is asked about.
    const [activeOthers, blockers] = await Promise.all([
      timings.measure("msg_members", () => activeMembersAmong(env, others, orgId, requestId)),
      loaded.value.conversation.kind === "direct"
        ? timings.measure("msg_blocks", () => blockersAmong(env, orgId, me, others))
        : Promise.resolve(new Set<string>()),
    ]);
    return { loaded, activeOthers, blockers };
  })();
  // Settle both before answering, so a refusal never races a read still in flight.
  const [authorized, read] = await Promise.allSettled([authorizing, reading]);
  if (authorized.status === "rejected") throw authorized.reason;
  if (!authorized.value.ok) return timed(authorized.value.response);
  if (read.status === "rejected") throw read.reason;
  const { loaded, activeOthers: activeOrNull, blockers: blockersOrNull } = read.value;
  if (!loaded.ok) return timed(conversationError(loaded.error, requestId));
  const context = loaded.value;

  if (!context.members.some((member) => member.userId === me)) {
    return timed(errorResponse("not_found", "Not found", 404, requestId));
  }
  const senderDevice = context.devices.find(
    (device) => device.id === input.senderDeviceId && device.userId === me,
  );
  if (!senderDevice) {
    return timed(
      errorResponse(
        MESSAGING_ERROR_CODES.SENDER_DEVICE_INVALID,
        "senderDeviceId is not one of your active devices in this workspace.",
        403,
        requestId,
      ),
    );
  }

  // Not knowing is not "no": guessing either way would change who this
  // message is encrypted to. The client retries.
  const activeOthers = activeOrNull;
  if (!activeOthers) return timed(unavailable(requestId));
  // The same for blocks: if they could not be read, nothing is delivered.
  const blockers = blockersOrNull;
  if (!blockers) return timed(unavailable(requestId));

  const expected: DeviceListEntry[] = [];
  const expectedIds = new Set<string>();
  for (const device of context.devices) {
    if (device.id === input.senderDeviceId) continue;
    // up-flow FL-1: a note to the member's own other devices names those and nobody else.
    if (input.ownDevicesOnly && device.userId !== me) continue;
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
    return timed(errorResponse(
      MESSAGING_ERROR_CODES.DEVICE_LIST_MISMATCH,
      "The envelopes do not match the conversation's devices. Nothing was stored. Encrypt for exactly the devices listed and send again.",
      409,
      requestId,
      { ...details },
    ));
  }

  // ── Delivery. Everything above was a read. ──
  const sentAt = Date.now();
  const key = parseIdempotencyKey(request.headers.get("idempotency-key"));
  const sendKey = key.ok && key.key ? `${input.senderDeviceId}:${key.key}` : undefined;
  const ownerOf = new Map(context.devices.map((device) => [device.id, device.userId]));
  const outcomes = await timings.measure("msg_deliver", () => Promise.all(
    input.envelopes.map((envelope): Promise<Delivery> => {
      // SF-1: a device of someone who blocked the sender is answered for, and handed nothing.
      if (blockers.has(ownerOf.get(envelope.deviceId) ?? "")) {
        return Promise.resolve(
          input.ephemeral ? { outcome: "offered" } : { outcome: "stored", id: unreadableEnvelopeId(sentAt), deliveredLive: true },
        );
      }
      return deliverEnvelope(env, orgId, envelope.deviceId, {
        conversationId: conversationPublicId(conversationId),
        senderUserId: me,
        senderDeviceId: devicePublicId(input.senderDeviceId),
        senderDeviceNumber: senderDevice.deviceNumber,
        type: envelope.type,
        ciphertext: envelope.ciphertext,
        sentAt,
        ephemeral: input.ephemeral,
        ...(sendKey ? { sendKey } : {}),
        // up-calls CL-4: a call rings the person called, never the caller's own other devices.
        ...(input.call && ownerOf.get(envelope.deviceId) !== me ? { call: true } : {}),
      });
    }),
  ));

  const stored: SentEnvelope[] = [];
  const dropped: string[] = [];
  const failed: string[] = [];
  const offlineDeviceIds: string[] = [];
  /** Devices to ring with a call push instead of the ordinary one (up-calls CL-4). */
  const callDeviceIds = new Set<string>();
  outcomes.forEach((outcome, index) => {
    const rawDeviceId = input.envelopes[index]!.deviceId;
    const deviceId = devicePublicId(rawDeviceId);
    if (outcome.outcome === "stored") {
      stored.push({ deviceId, id: outcome.id });
      // No push for a note between a member's own devices: it is not a message to be told about.
      // Nor for the caller's own other devices when a call starts: there is nothing for them to answer.
      const ownCopyOfCall = input.call && ownerOf.get(rawDeviceId) === me;
      if (!outcome.deliveredLive && !input.ephemeral && !input.ownDevicesOnly && !ownCopyOfCall) offlineDeviceIds.push(rawDeviceId);
      if (outcome.callPush) callDeviceIds.add(rawDeviceId);
    } else if (outcome.outcome === "revoked") dropped.push(deviceId);
    else if (outcome.outcome === "failed") failed.push(deviceId);
  });

  // Content-free wake-ups for recipient devices with no open socket: Web Push
  // (UP5) and, for the native app, APNs or FCM (up-mesh MS-12). Never for
  // ephemeral frames, and the HTTP answer never says who was offline. A
  // member who muted the conversation is left out (up-flow FL-2), unless the
  // sender marked their envelope as a mention. A send that starts a call
  // (up-calls CL-4) rings instead: a call push to each device of the person
  // called that the Mailbox allowed one for. All of it after the answer.
  const webPush = isPushConfigured(env);
  const nativePush = isApnsConfigured(env) || isFcmConfigured(env);
  if (offlineDeviceIds.length > 0 && (webPush || nativePush)) {
    const owners = ownerOf;
    const mentioned = new Set(input.envelopes.filter((envelope) => envelope.mention).map((envelope) => envelope.deviceId));
    const pushWork = (async () => {
      const toWake = await withoutMuted(
        env,
        orgId,
        conversationId,
        offlineDeviceIds.map((deviceId) => ({ deviceId, userId: owners.get(deviceId) ?? "", mention: mentioned.has(deviceId) })),
      );
      if (toWake.length === 0) return;
      await Promise.all([
        webPush ? notifyOfflineDevices(env, orgId, toWake, callDeviceIds) : undefined,
        nativePush ? notifyNativeDevices(env, orgId, toWake, callDeviceIds) : undefined,
      ]);
    })();
    if (ctx) ctx.waitUntil(pushWork);
    else await pushWork;
  }

  // An ephemeral envelope that could not be offered is simply gone: that is
  // what ephemeral means. A stored one that could not be stored is a message
  // someone will not get, and the sender has to know.
  const live = outcomes.filter((o) => o.outcome === "stored" && o.deliveredLive).length;
  const kind = input.ephemeral ? "ephemeral" : "message";
  if (failed.length > 0 && !input.ephemeral) {
    emitMetric("send", { outcome: "delivery_incomplete", kind, road: "server", envelopes: input.envelopes.length, live, ms: Date.now() - sentAt });
    const details: DeliveryIncompleteDetails = { delivered: stored, failed };
    return timed(errorResponse(
      MESSAGING_ERROR_CODES.DELIVERY_INCOMPLETE,
      "Some devices' mailboxes could not be reached. Send again: a device that already has this message ignores the repeat.",
      502,
      requestId,
      { ...details },
    ));
  }

  // The answer never says whether a recipient's socket was open: that would
  // be presence, and the server has none to give.
  emitMetric("send", { outcome: "ok", kind, road: "server", envelopes: input.envelopes.length, live, ms: Date.now() - sentAt });
  const body: SendMessageResponse = { sentAt: new Date(sentAt).toISOString(), envelopes: stored, dropped };
  return timed(successResponse(body, requestId, 201));
}
