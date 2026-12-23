import type { MeshBridgeOutcome, MeshBridgePacket, MeshBridgeResponse } from "@saas/contracts/messaging";
import { MESH_BRIDGE_LIMITS, MESSAGING_LIMITS, meshEnvelopeSigningText } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationRepository, createMeshRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { recordConversationEvent, recordMeshBridgeEvent } from "../audit.js";
import { activeMembersAmong, authorizeMember } from "../authz.js";
import { emitMetric } from "../metrics.js";
import { successResponse, validationError } from "../http.js";
import { conversationPublicId, devicePublicId, directConversationId, orgPublicId, parseConversationPublicId, parseDevicePublicId } from "../ids.js";
import { deliverEnvelope, spendBridgeBudget } from "../mailbox-client.js";
import { blockersAmong } from "./blocks.js";
import { base64ToBytes, base64UrlToBytes } from "../mesh-signing.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, mailboxMissing, unavailable } from "./shared.js";

/** A packet carried longer than this (the store's 12 hours, plus clock skew) is too old to hand over. */
const MAX_CARRY_MS = 13 * 3_600_000;
const SKEW_MS = 10 * 60_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));

/** The mesh's recipient hint (packages/mesh hint.ts): the server can tell who a packet is for; a carrier cannot. */
async function hintFor(org: string, device: string, day: number): Promise<string> {
  const digest = await sha256(new TextEncoder().encode(`up-mesh/hint\u0000${org}\u0000${device}\u0000${day}`));
  return hexOf(digest.slice(0, 16));
}

interface Checked {
  packet: MeshBridgePacket;
  conversationId: string;
  senderDeviceId: string;
  hintHex: string;
  ciphertext: Uint8Array;
  signature: Uint8Array;
}

function check(raw: unknown): Checked | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<MeshBridgePacket>;
  if (
    typeof p.hint !== "string" || !BASE64_RE.test(p.hint) ||
    typeof p.created !== "number" || !Number.isInteger(p.created) || p.created < 0 ||
    typeof p.conversationId !== "string" ||
    typeof p.senderUserId !== "string" || !ID_RE.test(p.senderUserId) ||
    typeof p.senderDeviceId !== "string" ||
    typeof p.senderDeviceNumber !== "number" || !Number.isInteger(p.senderDeviceNumber) ||
    typeof p.type !== "number" || !Number.isInteger(p.type) || p.type < 0 || p.type > 255 ||
    typeof p.ciphertext !== "string" || !BASE64_RE.test(p.ciphertext) ||
    typeof p.sentAt !== "string" || Number.isNaN(Date.parse(p.sentAt)) ||
    typeof p.signature !== "string" || !BASE64URL_RE.test(p.signature)
  ) {
    return null;
  }
  const conversationId = parseConversationPublicId(p.conversationId);
  const senderDeviceId = parseDevicePublicId(p.senderDeviceId);
  if (!conversationId || !senderDeviceId) return null;
  let hint: Uint8Array;
  let ciphertext: Uint8Array;
  let signature: Uint8Array;
  try {
    hint = base64ToBytes(p.hint);
    ciphertext = base64ToBytes(p.ciphertext);
    signature = base64UrlToBytes(p.signature);
  } catch {
    return null;
  }
  if (hint.length !== 16 || signature.length !== 64 || ciphertext.length === 0 || ciphertext.length > MESSAGING_LIMITS.maxCiphertextBytes) {
    return null;
  }
  return { packet: p as MeshBridgePacket, conversationId, senderDeviceId, hintHex: hexOf(hint), ciphertext, signature };
}

/**
 * POST /v1/organizations/{org}/mesh/bridge
 *
 * A phone with signal hands the server envelopes the offline mesh carried
 * for other members (up-mesh design §8). The carrier is only a carrier: it
 * must be a member of the workspace, but not of the conversation, and it
 * never needs to read anything. Each envelope is accepted only if
 *
 * - its sender's mesh credential is on record for this workspace, under the
 *   member it names, with a sign key, and was valid when the packet was made;
 * - the sender's Ed25519 signature over `meshEnvelopeSigningText` verifies
 *   with that key (so the carrier cannot forge or alter it);
 * - the sender is an active member of the workspace and of the conversation,
 *   sending from one of its active devices;
 * - its recipient hint names an active device of a member of the
 *   conversation (the server works this out; the carrier cannot).
 *
 * It is then stored in that device's Mailbox as if the sender had sent it,
 * once however many bridges hand it over (the Mailbox remembers a key made
 * from the signature).
 */
export async function handleMeshBridge(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const packets = (parsed.body as { packets?: unknown } | null)?.packets;
  if (!Array.isArray(packets) || packets.length === 0 || packets.length > MESH_BRIDGE_LIMITS.maxPackets) {
    return validationError(requestId, { packets: [`Between 1 and ${MESH_BRIDGE_LIMITS.maxPackets} packets`] });
  }
  if (bindingsMissing(env) || mailboxMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const started = Date.now();
  const org = orgPublicId(orgId);
  const results: MeshBridgeOutcome[] = [];
  const activeSenders = await activeMembersAmong(
    env,
    packets.map((p) => (p as Partial<MeshBridgePacket>)?.senderUserId).filter((u): u is string => typeof u === "string" && ID_RE.test(u)),
    orgId,
    requestId,
  );
  if (!activeSenders) return unavailable(requestId);
  const senders: Set<string> = activeSenders;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  const mesh = createMeshRepository(executor);
  const conversations = createConversationRepository(executor);
  const contexts = new Map<string, Awaited<ReturnType<typeof conversations.loadSendContext>>>();
  const recipientMembership = new Map<string, boolean>();
  try {
    for (const raw of packets) {
      const c = check(raw);
      if (!c) {
        results.push("refused");
        continue;
      }
      results.push(await bridgeOne(c));
    }
  } finally {
    await executor.dispose();
  }

  const delivered = results.filter((r) => r === "delivered").length;
  const refused = results.filter((r) => r === "refused").length;
  emitMetric("send", { outcome: refused === results.length ? "forbidden" : "ok", kind: "message", road: "bridge", envelopes: delivered, ms: Date.now() - started });
  const audit = createSqlExecutor(env.PLATFORM_DB!);
  try {
    await recordMeshBridgeEvent(audit, {
      orgId,
      actor,
      requestId,
      occurredAt: new Date(),
      payload: { packets: results.length, delivered, refused },
    });
  } finally {
    await audit.dispose();
  }
  const body: MeshBridgeResponse = { results };
  return successResponse(body, requestId);

  /**
   * A direct chat its sender started with no internet does not exist here
   * yet: its id is the one this server derives for the sender and one other
   * member (directConversationId). Find that member and open it, as the
   * sender's own first send would. The signature has already proven the sender.
   */
  async function openDirectStartedOffline(c: Checked): Promise<boolean> {
    const users = await mesh.usersWithActiveDevices(orgId);
    if (!users.ok) return false;
    let other: string | null = null;
    for (const user of users.value) {
      if (user === c.packet.senderUserId) continue;
      if ((await directConversationId(orgId, c.packet.senderUserId, user)) === c.conversationId) {
        other = user;
        break;
      }
    }
    if (!other) return false;
    const active = await activeMembersAmong(env, [other], orgId, requestId);
    if (!active?.has(other)) return false;
    const now = new Date();
    const created = await conversations.createConversation({
      id: c.conversationId,
      orgId,
      kind: "direct",
      createdBy: c.packet.senderUserId,
      members: [
        { userId: c.packet.senderUserId, role: "member" },
        { userId: other, role: "member" },
      ],
      now,
    });
    if (!created.ok) return false;
    if (created.value.created) {
      await recordConversationEvent(executor, {
        type: "conversation.created",
        orgId,
        actor,
        conversationId: created.value.conversation.id,
        requestId,
        occurredAt: now,
        description: "Direct conversation opened by a mesh bridge for its sender",
        payload: { kind: "direct", memberCount: 2 },
      });
    }
    return true;
  }

  /** Active membership of the workspace, asked once per person per request; `null` when it could not be asked. */
  async function isActiveMember(userId: string): Promise<boolean | null> {
    if (senders.has(userId)) return true;
    const known = recipientMembership.get(userId);
    if (known !== undefined) return known;
    const active = await activeMembersAmong(env, [userId], orgId, requestId);
    if (!active) return null;
    recipientMembership.set(userId, active.has(userId));
    return active.has(userId);
  }

  async function bridgeOne(c: Checked): Promise<MeshBridgeOutcome> {
    const now = Date.now();
    // How old the packet is comes from `sentAt`, which the sender's signature
    // covers (HD-9), and so does the day its recipient hint is looked up
    // under. `created` is the carrier's to write and decides nothing here: a
    // carrier cannot make an old packet young. (The app signs the moment it
    // puts the packet on the mesh, so the two agree on an honest phone.)
    const madeAt = Date.parse(c.packet.sentAt);
    if (!Number.isFinite(madeAt)) return "refused";
    if (madeAt > now + SKEW_MS || now - madeAt > MAX_CARRY_MS) return "refused";

    // The sender's credential, and its signature.
    const credential = await mesh.findCredential(orgId, c.senderDeviceId);
    if (!credential.ok) return "retry";
    const cred = credential.value;
    if (!cred || cred.userId !== c.packet.senderUserId || !cred.signKey || cred.expiresAt.getTime() < madeAt) return "refused";
    const text = meshEnvelopeSigningText({
      org,
      conversationId: c.packet.conversationId,
      senderDeviceId: c.packet.senderDeviceId,
      hintHex: c.hintHex,
      type: c.packet.type,
      sentAt: c.packet.sentAt,
      ciphertextSha256Hex: hexOf(await sha256(c.ciphertext)),
    });
    let valid = false;
    try {
      const key = await crypto.subtle.importKey("raw", base64ToBytes(cred.signKey) as BufferSource, { name: "Ed25519" }, false, ["verify"]);
      valid = await crypto.subtle.verify({ name: "Ed25519" }, key, c.signature as BufferSource, new TextEncoder().encode(text) as BufferSource);
    } catch {
      valid = false;
    }
    if (!valid) return "refused";
    if (!senders.has(c.packet.senderUserId)) return "refused";

    // The sender in the conversation, on an active device; the recipient from the hint.
    let context = contexts.get(c.conversationId);
    if (!context) {
      context = await conversations.loadSendContext(orgId, c.conversationId);
      if (!context.ok && context.error.kind === "not_found" && (await openDirectStartedOffline(c))) {
        context = await conversations.loadSendContext(orgId, c.conversationId);
      }
      contexts.set(c.conversationId, context);
    }
    if (!context.ok) return context.error.kind === "not_found" ? "refused" : "retry";
    const { members, devices } = context.value;
    if (!members.some((m) => m.userId === c.packet.senderUserId)) return "refused";
    const sender = devices.find((d) => d.id === c.senderDeviceId && d.userId === c.packet.senderUserId);
    if (!sender || sender.deviceNumber !== c.packet.senderDeviceNumber) return "refused";
    const day = Math.floor(madeAt / 86_400_000);
    let recipient: (typeof devices)[number] | null = null;
    for (const device of devices) {
      if (device.id === c.senderDeviceId) continue;
      for (const d of [day - 1, day, day + 1]) {
        if ((await hintFor(org, devicePublicId(device.id), d)) === c.hintHex) recipient = device;
      }
      if (recipient) break;
    }
    if (!recipient) return "refused";
    // The recipient is still a member of the workspace, as a send checks: a
    // device is not handed mail for a workspace its owner is no longer in.
    const recipientActive = await isActiveMember(recipient.userId);
    if (recipientActive === null) return "retry";
    if (!recipientActive) return "refused";

    // The sender's budget for bridged packets (HD-9): what its account could
    // send through the server in a minute, whoever carries them. Taken only
    // now, for a packet its signature has proven is the sender's, so nobody
    // can spend another member's budget with packets they did not sign.
    const within = await spendBridgeBudget(env, orgId, sender.id, 1, MESH_BRIDGE_LIMITS.perSenderPerMinute, 60);
    if (!within) return "retry";

    // SF-1: a bridged direct message to someone who blocked its sender is taken
    // and goes nowhere, exactly as the send path treats it. Not knowing is "retry".
    if (context.value.conversation.kind === "direct" && recipient.userId !== c.packet.senderUserId) {
      const blockers = await blockersAmong(env, orgId, c.packet.senderUserId, [recipient.userId]);
      if (!blockers) return "retry";
      if (blockers.has(recipient.userId)) return "delivered";
    }

    const outcome = await deliverEnvelope(env, orgId, recipient.id, {
      conversationId: conversationPublicId(c.conversationId),
      senderUserId: c.packet.senderUserId,
      senderDeviceId: devicePublicId(c.senderDeviceId),
      senderDeviceNumber: sender.deviceNumber,
      type: c.packet.type,
      ciphertext: c.packet.ciphertext,
      sentAt: now,
      ephemeral: false,
      // Two bridges handing over the same packet store it once.
      sendKey: `mesh:${hexOf(await sha256(c.signature))}`,
    });
    if (outcome.outcome === "stored" || outcome.outcome === "revoked") return outcome.outcome === "stored" ? "delivered" : "refused";
    return "retry";
  }
}
