// The messaging server, played in-process: the routes of
// packages/contracts/src/messaging.ts that UP2 and UP3 use (devices, prekeys,
// bundles, conversations, send with the device-list rule, socket tickets,
// acks) and the Mailbox's frame protocol v1. It keeps real state: the public
// keys a browser registered are the ones a bundle hands out, one-time keys
// are spent, envelopes wait in a mailbox per device until acked.
//
// No Playwright and no Jest here: the unit tests drive it directly, and the
// end-to-end test puts it behind route interception (fake-up-routes.ts).
// Every key and ciphertext that passes through is opaque base64, as on the
// real server; nothing is decrypted here and nothing is logged.
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";

export type Result = { status: number; data: unknown } | { status: number; error: { code: string; message: string; details: Record<string, unknown> } };

export const ok = (data: unknown, status = 200): Result => ({ status, data });
export const fail = (status: number, code: string, message = code, details: Record<string, unknown> = {}): Result => ({
  status,
  error: { code, message, details },
});

export interface FakePerson {
  userId: string;
  displayName: string | null;
  email: string | null;
  role: string;
}

interface Key {
  keyId: number;
  publicKey: string;
  signature?: string;
}

export interface FakeDevice {
  id: string;
  userId: string;
  deviceNumber: number;
  name: string;
  registrationId: number;
  identityKey: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  signedPreKey: Key;
  kyberLastResort: Key;
  oneTime: Key[];
  kyberOneTime: Key[];
}

export interface FakeConversation {
  id: string;
  kind: "direct" | "group";
  createdBy: string;
  createdAt: string;
  members: string[];
  roles?: Record<string, "admin" | "member">;
}

export interface StoredEnvelope {
  id: string;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderDeviceNumber: number;
  type: number;
  ciphertext: string;
  receivedAt: string;
}

/** What the server holds for an open socket. */
export interface SocketPeer {
  send(text: string): void;
  close(code: number, reason: string): void;
}

type SendFault = { status: number; code: string; details?: Record<string, unknown> } | "network";

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

export interface FakeStatusItem {
  id: string;
  authorUserId: string;
  authorDeviceId: string;
  ciphertext: string;
  createdAt: string;
  expiresAt: string;
}

export interface FakePhoto {
  bytes: Buffer;
  contentType: string;
  version: string;
}

export interface FakeDeviceLink {
  code: string;
  userId: string;
  deviceName: string;
  ephemeralPublicKey: string;
  status: "pending" | "approved";
  approverEphemeralPublicKey: string | null;
  wrappedIdentity: string | null;
  createdAt: string;
  expiresAt: string;
  approvedAt: string | null;
}

const LINK_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** The workspace the fake server plays (its internal UUID): direct conversation ids are derived from it. */
export const FAKE_ORG_UUID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

export class FakeUpServer {
  readonly people = new Map<string, FakePerson>();
  /** UP7: about lines and photos by person, and live Status items (ciphertext only). */
  readonly about = new Map<string, string>();
  readonly photos = new Map<string, FakePhoto>();
  readonly statusItems: FakeStatusItem[] = [];
  readonly devices = new Map<string, FakeDevice>();
  readonly deviceLinks = new Map<string, FakeDeviceLink>();
  readonly conversations = new Map<string, FakeConversation>();
  readonly mailboxes = new Map<string, StoredEnvelope[]>();
  readonly sockets = new Map<string, SocketPeer>();
  private readonly tickets = new Map<string, { deviceId: string; userId: string; expires: number }>();
  private readonly nextNumber = new Map<string, number>();
  private envelopeSerial = 0;
  /** Faults the next sends answer with, in order (then normal service). */
  readonly sendFaults: SendFault[] = [];
  /** Every send request, as received: for assertions about idempotency keys and device lists. */
  /**
   * Members whose copies of the next stored send are damaged on the way, so
   * they will not decrypt (up-actions AC-9). Emptied by that send.
   */
  readonly garbleNextFor: string[] = [];
  readonly sends: { userId: string; conversationId: string; idempotencyKey: string | null; body: { senderDeviceId: string; envelopes: { deviceId: string; type: number; ciphertext: string }[] } }[] = [];
  readonly bundleFetches: { userId: string; target: string; excludeDevice: string | null }[] = [];
  /** up-flow FL-2: `${userId}:${conversationId}` -> when the mute ends (ISO 8601 or "forever"). */
  readonly mutes = new Map<string, string>();
  /** up-safety SF-1: `${blocker}:${blocked}` -> when it was blocked. */
  readonly blocks = new Map<string, string>();
  /** up-safety SF-2: reports to the owners, as messaging-worker keeps them. */
  readonly reports: Array<{
    id: string;
    reporterUserId: string;
    reportedUserId: string | null;
    reportedBotId: string | null;
    reportedBotUsername: string | null;
    reason: string;
    note: string;
    messages: Array<{ senderUserId: string; sentAt: string; text: string }>;
    textUnavailable: boolean;
    state: "open" | "dismissed" | "acted";
    resolvedBy: string | null;
    resolvedAt: string | null;
    createdAt: string;
  }> = [];
  /** up-safety SF-1: false stands for a road that never asks the server (the mesh): the device alone enforces. */
  blocksEnforced = true;
  /** up-flow FL-2: every push the server would have sent: a stored envelope for a device with no open socket, less the muted. */
  readonly pushes: { deviceId: string; userId: string; conversationId: string }[] = [];
  /** Answers already given per idempotency key (the edge's store: final answers only, not 5xx or 429). */
  private readonly idempotency = new Map<string, Result>();
  /** up-calls CL-1: what the relay-credentials route answers, and who asked. */
  relay: "ok" | "not_configured" | "unavailable" = "not_configured";
  readonly relayRequests: string[] = [];
  now: () => Date = () => new Date();

  constructor(people: FakePerson[] = []) {
    for (const person of people) this.people.set(person.userId, person);
  }

  private iso(): string {
    return this.now().toISOString();
  }

  /** up-calls CL-1: STUN always; a made-up relay credential when the test says there is a relay. */
  private relayCredentials(caller: string): Result {
    this.relayRequests.push(caller);
    const now = this.now();
    const stun = { urls: ["stun:stun.cloudflare.com:3478"] };
    const turn = { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: `fake-${this.relayRequests.length}`, credential: "fake-credential" };
    return ok({
      relay: this.relay,
      iceServers: this.relay === "ok" ? [stun, turn] : [stun],
      expiresAt: this.relay === "ok" ? new Date(now.getTime() + 7_200_000).toISOString() : null,
      serverTime: now.toISOString(),
    });
  }

  private isMember(userId: string): boolean {
    return this.people.has(userId);
  }

  activeDevices(userId: string): FakeDevice[] {
    return [...this.devices.values()].filter((device) => device.userId === userId && !device.revokedAt);
  }

  private publicDevice(device: FakeDevice) {
    const { id, deviceNumber, name, registrationId, identityKey, createdAt, lastSeenAt, revokedAt } = device;
    return { id, deviceNumber, name, registrationId, identityKey, createdAt, lastSeenAt, revokedAt };
  }

  // -- devices ----------------------------------------------------------------

  registerDevice(userId: string, body: Record<string, unknown>): Result {
    const identityKey = String(body.identityKey);
    const others = this.activeDevices(userId).filter((device) => device.identityKey !== identityKey);
    const revokedDeviceIds: string[] = [];
    if (others.length > 0) {
      if (!body.replaceIdentity) return fail(409, "identity_key_mismatch", "This member has a device with a different identity key");
      for (const device of others) {
        this.revoke(device);
        revokedDeviceIds.push(device.id);
      }
    }
    const number = this.nextNumber.get(userId) ?? 1;
    this.nextNumber.set(userId, number + 1);
    const at = this.iso();
    const device: FakeDevice = {
      id: `dev_${hex(16)}`,
      userId,
      deviceNumber: number,
      name: String(body.name),
      registrationId: Number(body.registrationId),
      identityKey,
      createdAt: at,
      lastSeenAt: at,
      revokedAt: null,
      signedPreKey: body.signedPreKey as Key,
      kyberLastResort: body.kyberLastResortPreKey as Key,
      oneTime: [...((body.oneTimePreKeys as Key[]) ?? [])],
      kyberOneTime: [...((body.kyberOneTimePreKeys as Key[]) ?? [])],
    };
    this.devices.set(device.id, device);
    this.mailboxes.set(device.id, []);
    return ok(
      {
        device: this.publicDevice(device),
        revokedDeviceIds,
        prekeys: { oneTime: device.oneTime.length, kyberOneTime: device.kyberOneTime.length },
      },
      201,
    );
  }

  listDevices(userId: string): Result {
    return ok({ devices: this.activeDevices(userId).map((device) => this.publicDevice(device)) });
  }

  private ownDevice(userId: string, deviceId: string): FakeDevice | null {
    const device = this.devices.get(deviceId);
    return device && device.userId === userId && !device.revokedAt ? device : null;
  }

  private revoke(device: FakeDevice): void {
    device.revokedAt = this.iso();
    this.mailboxes.set(device.id, []);
    const socket = this.sockets.get(device.id);
    this.sockets.delete(device.id);
    socket?.close(4002, "revoked");
  }

  revokeDevice(userId: string, deviceId: string): Result {
    const device = this.ownDevice(userId, deviceId);
    if (!device) return fail(404, "not_found", "Not found");
    this.revoke(device);
    return ok({ device: this.publicDevice(device) });
  }

  preKeyCount(userId: string, deviceId: string): Result {
    const device = this.ownDevice(userId, deviceId);
    if (!device) return fail(404, "not_found", "Not found");
    return ok({ prekeys: { oneTime: device.oneTime.length, kyberOneTime: device.kyberOneTime.length } });
  }

  replenish(userId: string, deviceId: string, body: Record<string, unknown>): Result {
    const device = this.ownDevice(userId, deviceId);
    if (!device) return fail(404, "not_found", "Not found");
    device.oneTime.push(...((body.oneTimePreKeys as Key[]) ?? []));
    device.kyberOneTime.push(...((body.kyberOneTimePreKeys as Key[]) ?? []));
    if (body.signedPreKey) device.signedPreKey = body.signedPreKey as Key;
    if (body.kyberLastResortPreKey) device.kyberLastResort = body.kyberLastResortPreKey as Key;
    return ok({ prekeys: { oneTime: device.oneTime.length, kyberOneTime: device.kyberOneTime.length } });
  }

  fetchBundles(caller: string, target: string, excludeDevice: string | null): Result {
    this.bundleFetches.push({ userId: caller, target, excludeDevice });
    if (!this.isMember(caller) || !this.isMember(target)) return fail(404, "not_found", "Not found");
    if (excludeDevice && (caller !== target || !this.ownDevice(caller, excludeDevice))) {
      return fail(422, "validation_failed", "excludeDevice is not one of your devices");
    }
    const devices = this.activeDevices(target).filter((device) => device.id !== excludeDevice);
    const bundles = devices.map((device) => {
      const oneTime = device.oneTime.shift();
      const kyber = device.kyberOneTime.shift();
      return {
        deviceId: device.id,
        deviceNumber: device.deviceNumber,
        registrationId: device.registrationId,
        identityKey: device.identityKey,
        signedPreKey: device.signedPreKey,
        ...(oneTime ? { oneTimePreKey: oneTime } : {}),
        kyberPreKey: { ...(kyber ?? device.kyberLastResort), lastResort: !kyber },
      };
    });
    return ok({
      userId: target,
      deviceIds: devices.map((device) => device.id),
      devices: devices.map((device) => ({ deviceId: device.id, deviceNumber: device.deviceNumber })),
      bundles,
    });
  }

  // -- conversations --------------------------------------------------------------

  private publicConversation(conversation: FakeConversation) {
    return {
      id: conversation.id,
      kind: conversation.kind,
      createdBy: conversation.createdBy,
      createdAt: conversation.createdAt,
      members: conversation.members.map((userId) => ({
        userId,
        role: conversation.kind === "group" ? (conversation.roles?.[userId] ?? "member") : "member",
        joinedAt: conversation.createdAt,
      })),
    };
  }

  createConversation(caller: string, body: Record<string, unknown>): Result {
    if (body.kind === "group") {
      const raw = Array.isArray(body.userIds) ? (body.userIds as unknown[]).map(String) : [];
      const others = [...new Set(raw.filter((id) => id !== caller))];
      if (others.length < 1 || others.length + 1 > 100) {
        return fail(422, "validation_failed", "A group has 2 to 100 members, you included");
      }
      if (!others.every((id) => this.isMember(id))) {
        return fail(422, "validation_failed", "Every id must name an active member of this workspace");
      }
      const id = `cnv_${hex(16)}`;
      const members = [caller, ...others];
      const roles: Record<string, "admin" | "member"> = { [caller]: "admin" };
      for (const userId of others) roles[userId] = "member";
      const conversation: FakeConversation = { id, kind: "group", createdBy: caller, createdAt: this.iso(), members, roles };
      this.conversations.set(id, conversation);
      return ok({ conversation: this.publicConversation(conversation) }, 201);
    }
    if (body.kind !== "direct") return fail(422, "validation_failed", "Invalid conversation kind");
    const other = String(body.userId);
    if (other === caller || !this.isMember(other)) return fail(404, "not_found", "Not found");
    const pair = [caller, other].sort();
    // messaging-worker's directConversationId: the same two members always get the same id (the mesh relies on it).
    const id = `cnv_${createHash("sha256").update(`up:direct:v1\n${FAKE_ORG_UUID}\n${pair[0]}\n${pair[1]}`).digest("hex").slice(0, 32)}`;
    const existing = this.conversations.get(id);
    if (existing) return ok({ conversation: this.publicConversation(existing) });
    const conversation: FakeConversation = { id, kind: "direct", createdBy: caller, createdAt: this.iso(), members: pair };
    this.conversations.set(id, conversation);
    return ok({ conversation: this.publicConversation(conversation) }, 201);
  }

  updateMembers(caller: string, id: string, body: Record<string, unknown>): Result {
    const conversation = this.conversations.get(id);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    if (conversation.kind !== "group") return fail(409, "direct_conversation_immutable", "Direct conversations cannot change members");
    const add = Array.isArray(body.add) ? [...new Set((body.add as unknown[]).map(String))] : [];
    const remove = Array.isArray(body.remove) ? [...new Set((body.remove as unknown[]).map(String))] : [];
    const isAdmin = conversation.roles?.[caller] === "admin";
    const selfLeaveOnly = add.length === 0 && remove.length === 1 && remove[0] === caller;
    if (!isAdmin && !selfLeaveOnly) return fail(403, "forbidden", "Only group admins can add or remove members");
    if (!add.every((uid) => this.isMember(uid))) return fail(422, "validation_failed", "Every id must name an active member");
    const nextMembers = conversation.members.filter((uid) => !remove.includes(uid));
    for (const uid of add) {
      if (!nextMembers.includes(uid)) {
        nextMembers.push(uid);
        if (conversation.roles) conversation.roles[uid] = "member";
      }
    }
    if (nextMembers.length > 100) return fail(409, "conversation_full", "Conversation full");
    for (const uid of remove) {
      if (conversation.roles) delete conversation.roles[uid];
    }
    if (conversation.roles && nextMembers.length > 0 && !nextMembers.some((uid) => conversation.roles![uid] === "admin")) {
      conversation.roles[nextMembers[0]!] = "admin";
    }
    conversation.members = nextMembers;
    return ok({ conversation: this.publicConversation(conversation) });
  }

  /** up-groups GR-1: messaging-worker's PUT …/conversations/{cnv}/roles. */
  updateRoles(caller: string, id: string, body: Record<string, unknown>): Result {
    const conversation = this.conversations.get(id);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    if (conversation.kind !== "group") return fail(409, "direct_conversation_immutable", "Direct conversations have no roles");
    const roles = (conversation.roles ??= {});
    if (roles[caller] !== "admin") return fail(403, "forbidden", "Only an admin of the group can change who its admins are.");
    const promote = Array.isArray(body.promote) ? [...new Set((body.promote as unknown[]).map(String))] : [];
    const demote = Array.isArray(body.demote) ? [...new Set((body.demote as unknown[]).map(String))] : [];
    if (promote.length + demote.length === 0 || promote.some((uid) => demote.includes(uid))) {
      return fail(422, "validation_failed", "Provide promote or demote");
    }
    if (![...promote, ...demote].every((uid) => conversation.members.includes(uid))) {
      return fail(422, "validation_failed", "Every id must name a current member of the group");
    }
    const adminsAfter = conversation.members.filter((uid) => promote.includes(uid) || (roles[uid] === "admin" && !demote.includes(uid)));
    if (adminsAfter.length === 0) return fail(409, "last_admin", "A group keeps at least one admin.");
    for (const uid of promote) roles[uid] = "admin";
    for (const uid of demote) roles[uid] = "member";
    return ok({ conversation: this.publicConversation(conversation) });
  }

  // -- group invite links (up-groups GR-3) ------------------------------------------

  /** conversation id → its invite link, as messaging-worker's table holds it. */
  readonly invites = new Map<string, { conversationId: string; token: string; createdBy: string; createdAt: string }>();

  private adminOf(caller: string, id: string): Result | FakeConversation {
    const conversation = this.conversations.get(id);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    if (conversation.kind !== "group") return fail(409, "direct_conversation_immutable", "Direct conversations have no invite link");
    if (conversation.roles?.[caller] !== "admin") return fail(403, "forbidden", "Only an admin of the group can read or change its invite link.");
    return conversation;
  }

  invite(caller: string, id: string, method: string): Result {
    const conversation = this.adminOf(caller, id);
    if (!("members" in conversation)) return conversation;
    if (method === "GET") {
      return ok({ invite: this.invites.get(id) ?? null });
    }
    if (method === "PUT") {
      const invite = { conversationId: id, token: randomBytes(16).toString("base64url"), createdBy: caller, createdAt: this.iso() };
      this.invites.set(id, invite);
      return ok({ invite });
    }
    return ok({ removed: this.invites.delete(id) });
  }

  joinByInvite(caller: string, id: string, body: Record<string, unknown>): Result {
    if (!this.isMember(caller)) return fail(404, "not_found", "Not found");
    if (typeof body.token !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(body.token)) return fail(422, "validation_failed", "Must be an invite link's token");
    const conversation = this.conversations.get(id);
    const invite = this.invites.get(id);
    if (!conversation || conversation.kind !== "group" || !invite || invite.token !== body.token) return fail(404, "not_found", "Not found");
    if (conversation.members.includes(caller)) return ok({ conversation: this.publicConversation(conversation) });
    if (conversation.members.length >= 100) return fail(409, "conversation_full", "Conversation full");
    conversation.members.push(caller);
    (conversation.roles ??= {})[caller] = "member";
    return ok({ conversation: this.publicConversation(conversation) }, 201);
  }

  listConversations(caller: string): Result {
    const mine = [...this.conversations.values()]
      .filter((conversation) => conversation.members.includes(caller))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return ok({ conversations: mine.map((conversation) => this.publicConversation(conversation)) });
  }

  getConversation(caller: string, id: string): Result {
    const conversation = this.conversations.get(id);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    return ok({ conversation: this.publicConversation(conversation) });
  }

  // -- send ---------------------------------------------------------------------

  /** The devices a send must cover: every active device of every member, minus the sender's. */
  expectedDevices(conversation: FakeConversation, senderDeviceId: string) {
    return conversation.members
      .filter((userId) => this.isMember(userId))
      .flatMap((userId) => this.activeDevices(userId))
      .filter((device) => device.id !== senderDeviceId)
      .map((device) => ({ userId: device.userId, deviceId: device.id, deviceNumber: device.deviceNumber }));
  }

  send(caller: string, conversationId: string, body: Record<string, unknown>, idempotencyKey: string | null): Result | "network" {
    const request = body as FakeUpServer["sends"][number]["body"];
    this.sends.push({ userId: caller, conversationId, idempotencyKey, body: request });
    const scope = idempotencyKey ? `${caller}:${conversationId}:${idempotencyKey}` : null;
    if (scope && this.idempotency.has(scope)) return this.idempotency.get(scope)!;

    const fault = this.sendFaults.shift();
    if (fault === "network") {
      // The request landed, and the answer was lost on the way back.
      const result = this.deliver(caller, conversationId, request);
      if (scope && result.status < 500) this.idempotency.set(scope, result);
      return "network";
    }
    if (fault) return fail(fault.status, fault.code, fault.code, fault.details ?? {});
    const result = this.deliver(caller, conversationId, request);
    if (scope && result.status < 500 && result.status !== 429) this.idempotency.set(scope, result);
    return result;
  }

  private deliver(caller: string, conversationId: string, request: FakeUpServer["sends"][number]["body"]): Result {
    const conversation = this.conversations.get(conversationId);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    const sender = this.ownDevice(caller, request.senderDeviceId);
    if (!sender) return fail(403, "sender_device_invalid", "senderDeviceId is not one of your active devices");
    // up-flow FL-1: a note for the member's own other devices names those and nobody else.
    const ownOnly = (request as { ownDevicesOnly?: boolean }).ownDevicesOnly === true;
    const expected = this.expectedDevices(conversation, sender.id).filter((device) => !ownOnly || device.userId === caller);
    const want = new Set(expected.map((device) => device.deviceId));
    const got = new Set(request.envelopes.map((envelope) => envelope.deviceId));
    const missing = [...want].filter((id) => !got.has(id));
    const extra = [...got].filter((id) => !want.has(id));
    if (missing.length || extra.length || got.size !== request.envelopes.length) {
      return fail(409, "device_list_mismatch", "The envelopes do not cover the conversation's devices", {
        devices: expected,
        missing,
        extra,
      });
    }
    const at = this.iso();
    if ((request as { ephemeral?: boolean }).ephemeral) {
      for (const envelope of request.envelopes) {
        const frame = {
          v: 1,
          type: "ephemeral",
          envelope: {
            conversationId,
            senderUserId: caller,
            senderDeviceId: sender.id,
            senderDeviceNumber: sender.deviceNumber,
            type: envelope.type,
            ciphertext: envelope.ciphertext,
            sentAt: at,
          },
        };
        if (this.blockedAt(conversation, caller, envelope.deviceId)) continue;
        this.sockets.get(envelope.deviceId)?.send(JSON.stringify(frame));
      }
      return ok({ sentAt: at, envelopes: [], dropped: [] }, 201);
    }
    const garbled = new Set(this.garbleNextFor.splice(0));
    const sent = request.envelopes.map((envelope) => {
      // SF-1: a direct message for someone who blocked the sender is answered as stored and goes nowhere.
      if (this.blockedAt(conversation, caller, envelope.deviceId)) {
        return { deviceId: envelope.deviceId, id: `env_${String(++this.envelopeSerial).padStart(32, "0")}` };
      }
      if (garbled.has(this.devices.get(envelope.deviceId)?.userId ?? "")) {
        // The last bytes (the MAC, or the signature) no longer match.
        const bytes = Buffer.from(envelope.ciphertext, "base64");
        for (let i = Math.max(0, bytes.length - 8); i < bytes.length; i++) bytes[i] = bytes[i]! ^ 0xff;
        envelope = { ...envelope, ciphertext: bytes.toString("base64") };
      }
      const stored: StoredEnvelope = {
        id: `env_${String(++this.envelopeSerial).padStart(32, "0")}`,
        conversationId,
        senderUserId: caller,
        senderDeviceId: sender.id,
        senderDeviceNumber: sender.deviceNumber,
        type: envelope.type,
        ciphertext: envelope.ciphertext,
        receivedAt: at,
      };
      this.mailboxes.get(envelope.deviceId)!.push(stored);
      const socket = this.sockets.get(envelope.deviceId);
      socket?.send(JSON.stringify({ v: 1, type: "envelope", envelope: stored }));
      // The push, as messaging-worker decides it (FL-1, FL-2): nobody with an open socket, no note between
      // own devices, and nobody who muted the conversation unless their envelope is marked as a mention.
      const owner = this.devices.get(envelope.deviceId)?.userId ?? "";
      const mention = (envelope as { mention?: boolean }).mention === true;
      if (!socket && !ownOnly && (mention || !this.isMuted(owner, conversationId))) {
        this.pushes.push({ deviceId: envelope.deviceId, userId: owner, conversationId });
      }
      return { deviceId: envelope.deviceId, id: stored.id };
    });
    return ok({ sentAt: at, envelopes: sent, dropped: [] }, 201);
  }

  // -- blocked people (up-safety SF-1) -------------------------------------------------

  private blockedAt(conversation: { kind: string }, sender: string, deviceId: string): boolean {
    if (!this.blocksEnforced || conversation.kind !== "direct") return false;
    const owner = this.devices.get(deviceId)?.userId ?? "";
    return this.blocks.has(`${owner}:${sender}`);
  }

  private putBlock(caller: string, userId: string): Result {
    if (userId === caller) return fail(422, "validation_failed", "You cannot block yourself");
    if (!this.isMember(userId)) return fail(404, "not_found", "Not found");
    const key = `${caller}:${userId}`;
    if (!this.blocks.has(key)) this.blocks.set(key, this.iso());
    return ok({ block: { userId, blockedAt: this.blocks.get(key)! } });
  }

  private listBlocks(caller: string): Result {
    const blocks = [...this.blocks.entries()]
      .filter(([key]) => key.startsWith(`${caller}:`))
      .map(([key, blockedAt]) => ({ userId: key.slice(caller.length + 1), blockedAt }));
    return ok({ blocks });
  }

  // -- reports (up-safety SF-2) ----------------------------------------------------------

  private isOwner(userId: string): boolean {
    return this.people.get(userId)?.role === "owner";
  }

  private createReport(caller: string, body: Record<string, unknown>): Result {
    const reportedBotId = typeof body.reportedBotId === "string" ? body.reportedBotId : null;
    const reportedUserId = reportedBotId ? null : String(body.reportedUserId ?? "");
    const reason = String(body.reason ?? "");
    if (!["spam", "harassment", "illegal", "other"].includes(reason)) return fail(422, "validation_failed", "Bad reason");
    if (reportedUserId === caller) return fail(422, "validation_failed", "You can't report yourself");
    if (reportedUserId !== null && !this.isMember(reportedUserId)) return fail(404, "not_found", "Not found");
    const messages = (Array.isArray(body.messages) ? body.messages : []) as Array<{ senderUserId: string; sentAt: string; text: string }>;
    const report = {
      id: `rpt_${String(this.reports.length + 1).padStart(32, "0")}`,
      reporterUserId: caller,
      reportedUserId,
      reportedBotId,
      reportedBotUsername: reportedBotId ? String(body.reportedBotUsername ?? "") : null,
      reason,
      note: typeof body.note === "string" ? body.note : "",
      messages: messages.map((m) => ({ senderUserId: m.senderUserId, sentAt: m.sentAt, text: m.text })),
      textUnavailable: false,
      state: "open" as const,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: this.iso(),
    };
    this.reports.push(report);
    return ok({ report: { id: report.id, createdAt: report.createdAt } }, 201);
  }

  private listReports(caller: string): Result {
    if (!this.isOwner(caller)) return fail(403, "forbidden", "Only the workspace's owners can review reports");
    const open = this.reports.filter((r) => r.state === "open");
    const closed = this.reports.filter((r) => r.state !== "open");
    return ok({ reports: [...open.reverse(), ...closed.reverse()] });
  }

  private resolveReport(caller: string, id: string, body: Record<string, unknown>): Result {
    if (!this.isOwner(caller)) return fail(403, "forbidden", "Only the workspace's owners can review reports");
    const report = this.reports.find((r) => r.id === id && r.state === "open");
    if (!report) return fail(404, "not_found", "Not found");
    if (body.state !== "dismissed" && body.state !== "acted") return fail(422, "validation_failed", "Bad state");
    report.state = body.state;
    // As messaging-worker does: dismissing deletes what the reporter wrote and attached.
    if (body.state === "dismissed") {
      report.note = "";
      report.messages = [];
    }
    report.resolvedBy = caller;
    report.resolvedAt = this.iso();
    return ok({ report });
  }

  // -- muted conversations (up-flow FL-2) ---------------------------------------------

  isMuted(userId: string, conversationId: string): boolean {
    const until = this.mutes.get(`${userId}:${conversationId}`);
    return until === "forever" || (until !== undefined && Date.parse(until) > this.now().getTime());
  }

  private putMute(caller: string, conversationId: string, body: Record<string, unknown>): Result {
    const conversation = this.conversations.get(conversationId);
    if (!conversation || !conversation.members.includes(caller)) return fail(404, "not_found", "Not found");
    const key = `${caller}:${conversationId}`;
    if (body.until === null) {
      this.mutes.delete(key);
      return ok({ mute: null });
    }
    const until = body.until === "forever" ? "forever" : typeof body.until === "string" && Date.parse(body.until) > this.now().getTime() ? new Date(body.until).toISOString() : null;
    if (!until) return fail(422, "validation_failed", "Bad until");
    this.mutes.set(key, until);
    return ok({ mute: { conversationId, until } });
  }

  private listMutes(caller: string): Result {
    const mutes = [...this.mutes.entries()]
      .filter(([key]) => key.startsWith(`${caller}:`))
      .map(([key, until]) => ({ conversationId: key.slice(caller.length + 1), until }))
      .filter((mute) => this.isMuted(caller, mute.conversationId));
    return ok({ mutes });
  }

  // -- the mesh bridge (up-mesh MS-10) ---------------------------------------------

  /** Each device's Ed25519 mesh sign key (base64), as its credential request named it. */
  readonly meshSignKeys = new Map<string, string>();
  /** The workspace's public id, as the mesh names it. */
  readonly orgPublicId = `org_${FAKE_ORG_UUID.replace(/-/g, "")}`;

  /**
   * POST …/mesh/bridge, as messaging-worker answers it: the sender's signature
   * checked with its sign key, the recipient found from the hint, a direct chat
   * started offline opened, the envelope stored once.
   */
  private bridge(caller: string, body: Record<string, unknown>): Result {
    if (!this.isMember(caller)) return fail(404, "not_found", "Not found");
    const packets = Array.isArray(body.packets) ? (body.packets as Array<Record<string, unknown>>) : [];
    if (packets.length === 0 || packets.length > 50) return fail(422, "validation_failed", "packets");
    const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
    const results = packets.map((p) => {
      const sender = this.devices.get(String(p.senderDeviceId));
      const signKey = this.meshSignKeys.get(String(p.senderDeviceId));
      if (!sender || sender.revokedAt || sender.userId !== p.senderUserId || !signKey) return "refused";
      const hintHex = Buffer.from(String(p.hint), "base64").toString("hex");
      const ciphertext = Buffer.from(String(p.ciphertext), "base64");
      const text = [
        "up-mesh-envelope/v1",
        this.orgPublicId,
        String(p.conversationId),
        String(p.senderDeviceId),
        hintHex,
        String(p.type),
        String(p.sentAt),
        sha(ciphertext),
      ].join("\n");
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(signKey, "base64")]);
      const key = createPublicKey({ key: spki, format: "der", type: "spki" });
      if (!verifySignature(null, Buffer.from(text), key, Buffer.from(String(p.signature), "base64url"))) return "refused";
      const conversationId = String(p.conversationId);
      let conversation = this.conversations.get(conversationId);
      if (!conversation) {
        // A direct chat started offline: find the member whose pair with the sender has this id.
        const other = [...this.people.keys()].find((u) => {
          if (u === sender.userId) return false;
          const pair = [sender.userId, u].sort();
          return `cnv_${sha(`up:direct:v1\n${FAKE_ORG_UUID}\n${pair[0]}\n${pair[1]}`).slice(0, 32)}` === conversationId;
        });
        if (!other) return "refused";
        conversation = { id: conversationId, kind: "direct", createdBy: sender.userId, createdAt: this.iso(), members: [sender.userId, other].sort() };
        this.conversations.set(conversationId, conversation);
      }
      if (!conversation.members.includes(sender.userId)) return "refused";
      const day = Math.floor((Number(p.created) * 1000) / 86_400_000);
      const recipient = conversation.members
        .flatMap((u) => this.activeDevices(u))
        .find((d) => d.id !== sender.id && [day - 1, day, day + 1].some((x) => sha(`up-mesh/hint\u0000${this.orgPublicId}\u0000${d.id}\u0000${x}`).slice(0, 32) === hintHex));
      if (!recipient) return "refused";
      const sendKey = `mesh:${sha(String(p.signature))}`;
      if (this.bridged.has(`${recipient.id}|${sendKey}`)) return "delivered";
      this.bridged.add(`${recipient.id}|${sendKey}`);
      const stored: StoredEnvelope = {
        id: `env_${String(++this.envelopeSerial).padStart(32, "0")}`,
        conversationId,
        senderUserId: sender.userId,
        senderDeviceId: sender.id,
        senderDeviceNumber: sender.deviceNumber,
        type: Number(p.type),
        ciphertext: String(p.ciphertext),
        receivedAt: this.iso(),
      };
      this.mailboxes.get(recipient.id)!.push(stored);
      this.sockets.get(recipient.id)?.send(JSON.stringify({ v: 1, type: "envelope", envelope: stored }));
      return "delivered";
    });
    return ok({ results });
  }

  private readonly bridged = new Set<string>();

  // -- the socket -------------------------------------------------------------------

  createTicket(caller: string, deviceId: string): Result {
    if (!this.ownDevice(caller, deviceId)) return fail(404, "not_found", "Not found");
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(ticket, { deviceId, userId: caller, expires: Date.now() + 30_000 });
    return ok({ ticket, expiresAt: new Date(Date.now() + 30_000).toISOString() }, 201);
  }

  /**
   * A WebSocket upgrade on `…/devices/{dev}/socket` with these subprotocols.
   * Returns the frame handler for the connection, or null (refused).
   */
  connect(deviceId: string, protocols: string[], peer: SocketPeer): ((text: string) => void) | null {
    if (!protocols.includes("up.v1")) return null;
    const offered = protocols.find((protocol) => protocol.startsWith("up.ticket."));
    const ticket = offered ? this.tickets.get(offered.slice("up.ticket.".length)) : undefined;
    if (offered) this.tickets.delete(offered.slice("up.ticket.".length));
    if (!ticket || ticket.deviceId !== deviceId || ticket.expires < Date.now() || !this.ownDevice(ticket.userId, deviceId)) return null;

    const previous = this.sockets.get(deviceId);
    this.sockets.set(deviceId, peer);
    previous?.close(4001, "replaced");
    const pending = this.mailboxes.get(deviceId) ?? [];
    peer.send(JSON.stringify({ v: 1, type: "hello", deviceId, pending: pending.length }));
    for (const envelope of pending) peer.send(JSON.stringify({ v: 1, type: "envelope", envelope }));

    return (text: string) => {
      if (text === '{"v":1,"type":"ping"}') return peer.send('{"v":1,"type":"pong"}');
      let frame: { v?: unknown; type?: unknown; ids?: unknown };
      try {
        frame = JSON.parse(text) as typeof frame;
      } catch {
        return peer.send(JSON.stringify({ v: 1, type: "error", code: "invalid_frame", message: "not JSON" }));
      }
      if (frame.v !== 1) return peer.send(JSON.stringify({ v: 1, type: "error", code: "unsupported_version", message: "v" }));
      if (frame.type === "ack" && Array.isArray(frame.ids)) return void this.ack(deviceId, frame.ids as string[]);
      peer.send(JSON.stringify({ v: 1, type: "error", code: "invalid_frame", message: "unknown frame" }));
    };
  }

  disconnect(deviceId: string, peer: SocketPeer): void {
    if (this.sockets.get(deviceId) === peer) this.sockets.delete(deviceId);
  }

  ack(deviceId: string, ids: string[]): number {
    const box = this.mailboxes.get(deviceId) ?? [];
    const drop = new Set(ids);
    const kept = box.filter((envelope) => !drop.has(envelope.id));
    this.mailboxes.set(deviceId, kept);
    return box.length - kept.length;
  }

  // -- profiles and Status (UP7) ------------------------------------------------------

  photoRef(orgId: string, userId: string): { url: string; version: string } | null {
    const photo = this.photos.get(userId);
    return photo ? { url: `/v1/organizations/${orgId}/members/${userId}/photo?v=${photo.version}`, version: photo.version } : null;
  }

  /** PUT /v1/auth/profile/photo: the server's checks (size, magic bytes). */
  setPhoto(userId: string, bytes: Buffer, contentType: string): Result {
    if (bytes.length === 0 || bytes.length > 65_536) return fail(413, "payload_too_large", "At most 64 KiB");
    const jpeg = contentType === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp =
      contentType === "image/webp" &&
      bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
      bytes.subarray(8, 12).toString("latin1") === "WEBP" &&
      bytes.readUInt32LE(4) + 8 === bytes.length;
    if (!jpeg && !webp) return fail(415, "unsupported_media_type", "Not a WebP or JPEG");
    const version = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    this.photos.set(userId, { bytes, contentType, version });
    return ok({ photo: { url: `/v1/auth/profile/photo?v=${version}`, version, contentType, size: bytes.length } });
  }

  private liveStatus(): FakeStatusItem[] {
    const now = this.now().getTime();
    return this.statusItems.filter((item) => Date.parse(item.expiresAt) > now && this.isMember(item.authorUserId));
  }

  private statusSummary(item: FakeStatusItem) {
    const { ciphertext, ...rest } = item;
    return { ...rest, size: Buffer.from(ciphertext, "base64").length };
  }

  postStatus(caller: string, body: Record<string, unknown>): Result {
    const device = this.ownDevice(caller, String(body.authorDeviceId));
    if (!device) return fail(403, "author_device_invalid", "authorDeviceId is not one of your active devices");
    const ciphertext = String(body.ciphertext ?? "");
    const size = Buffer.from(ciphertext, "base64").length;
    if (size < 1 || size > 716_800) return fail(422, "validation_failed", "ciphertext size");
    if (this.liveStatus().filter((item) => item.authorUserId === caller).length >= 30) return fail(409, "status_limit_reached", "30 live items");
    const created = this.now();
    const item: FakeStatusItem = {
      id: `sts_${hex(16)}`,
      authorUserId: caller,
      authorDeviceId: device.id,
      ciphertext,
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + 86_400_000).toISOString(),
    };
    this.statusItems.push(item);
    return ok({ status: { id: item.id, createdAt: item.createdAt, expiresAt: item.expiresAt } }, 201);
  }

  /** Every route under /v1/organizations/{org}, by method and the rest of the path. */
  route(caller: string, method: string, rest: string, query: URLSearchParams, body: unknown, idempotencyKey: string | null): Result | "network" | null {
    const b = (body ?? {}) as Record<string, unknown>;
    if (rest === "/devices") {
      if (method === "GET") return this.listDevices(caller);
      if (method === "POST") return this.registerDevice(caller, b);
    }
    if (rest === "/devices/links" && method === "POST") {
      const rawBytes = randomBytes(8);
      let code = "";
      for (let i = 0; i < 8; i++) {
        if (i === 4) code += "-";
        code += LINK_ALPHABET[rawBytes[i]! % LINK_ALPHABET.length]!;
      }
      const now = this.now();
      const link: FakeDeviceLink = {
        code,
        userId: caller,
        deviceName: String(b.deviceName ?? "Browser"),
        ephemeralPublicKey: String(b.ephemeralPublicKey ?? ""),
        status: "pending",
        approverEphemeralPublicKey: null,
        wrappedIdentity: null,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 300_000).toISOString(),
        approvedAt: null,
      };
      this.deviceLinks.set(code, link);
      return ok({ link }, 201);
    }
    let m = /^\/devices\/links\/([^/]+)\/approve$/.exec(rest);
    if (m && method === "POST") {
      const code = decodeURIComponent(m[1]!).toUpperCase();
      const link = this.deviceLinks.get(code);
      if (!link || link.userId !== caller || link.status !== "pending") return fail(404, "not_found", "Not found");
      link.status = "approved";
      link.approverEphemeralPublicKey = String(b.approverEphemeralPublicKey ?? "");
      link.wrappedIdentity = String(b.wrappedIdentity ?? "");
      link.approvedAt = this.iso();
      return ok({ link });
    }
    m = /^\/devices\/links\/([^/]+)$/.exec(rest);
    if (m) {
      const code = decodeURIComponent(m[1]!).toUpperCase();
      const link = this.deviceLinks.get(code);
      if (method === "GET") {
        if (!link || link.userId !== caller) return fail(404, "not_found", "Not found");
        return ok({ link });
      }
      if (method === "DELETE") {
        const deleted = link?.userId === caller ? this.deviceLinks.delete(code) : false;
        return ok({ deleted });
      }
    }
    m = /^\/devices\/(dev_[0-9a-f]{32})$/.exec(rest);
    if (m && method === "DELETE") return this.revokeDevice(caller, m[1]!);
    m = /^\/devices\/(dev_[0-9a-f]{32})\/prekeys\/count$/.exec(rest);
    if (m && method === "GET") return this.preKeyCount(caller, m[1]!);
    m = /^\/devices\/(dev_[0-9a-f]{32})\/prekeys$/.exec(rest);
    if (m && method === "PUT") return this.replenish(caller, m[1]!, b);
    m = /^\/devices\/(dev_[0-9a-f]{32})\/socket-tickets$/.exec(rest);
    if (m && method === "POST") return this.createTicket(caller, m[1]!);
    m = /^\/devices\/(dev_[0-9a-f]{32})\/acks$/.exec(rest);
    if (m && method === "POST") {
      if (!this.ownDevice(caller, m[1]!)) return fail(404, "not_found", "Not found");
      return ok({ acked: this.ack(m[1]!, (b.ids as string[]) ?? []) });
    }
    m = /^\/members\/(usr_[0-9a-f]+)\/prekey-bundles$/.exec(rest);
    if (m && method === "GET") return this.fetchBundles(caller, m[1]!, query.get("excludeDevice"));
    if (rest === "/conversations") {
      if (method === "POST") return this.createConversation(caller, b);
      if (method === "GET") return this.listConversations(caller);
    }
    m = /^\/conversations\/(cnv_[0-9a-f]{32})$/.exec(rest);
    if (m && method === "GET") return this.getConversation(caller, m[1]!);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/members$/.exec(rest);
    if (m && method === "PUT") return this.updateMembers(caller, m[1]!, b);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/roles$/.exec(rest);
    if (m && method === "PUT") return this.updateRoles(caller, m[1]!, b);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/invite$/.exec(rest);
    if (m && (method === "GET" || method === "PUT" || method === "DELETE")) return this.invite(caller, m[1]!, method);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/join$/.exec(rest);
    if (m && method === "POST") return this.joinByInvite(caller, m[1]!, b);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/messages$/.exec(rest);
    if (m && method === "POST") return this.send(caller, m[1]!, b, idempotencyKey);
    m = /^\/conversations\/(cnv_[0-9a-f]{32})\/mute$/.exec(rest);
    if (m && method === "PUT") return this.putMute(caller, m[1]!, b);
    if (rest === "/conversation-mutes" && method === "GET") return this.listMutes(caller);
    m = /^\/blocks\/(usr_[0-9a-f]{32})$/.exec(rest);
    if (m && method === "PUT") return this.putBlock(caller, m[1]!);
    if (m && method === "DELETE") {
      this.blocks.delete(`${caller}:${m[1]!}`);
      return ok({ removed: true });
    }
    if (rest === "/blocks" && method === "GET") return this.listBlocks(caller);
    if (rest === "/reports" && method === "POST") return this.createReport(caller, b);
    if (rest === "/reports" && method === "GET") return this.listReports(caller);
    m = /^\/reports\/(rpt_[0-9a-f]{32})$/.exec(rest);
    if (m && method === "PATCH") return this.resolveReport(caller, m[1]!, b);
    if (rest === "/mesh/bridge" && method === "POST") return this.bridge(caller, b);
    // Web Push is not set up in the fake deployment: Settings → Notifications asks, and is told so.
    if (rest === "/push/config" && method === "GET") return ok({ enabled: false, vapidPublicKey: null });
    if (!this.isMember(caller)) return fail(404, "not_found", "Not found");
    if (rest === "/calls/relay-credentials" && method === "POST") return this.relayCredentials(caller);
    if (rest === "/status") {
      if (method === "POST") return this.postStatus(caller, b);
      if (method === "GET") {
        const items = this.liveStatus().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        return ok({ items: items.map((item) => this.statusSummary(item)) });
      }
    }
    m = /^\/status\/(sts_[0-9a-f]{32})$/.exec(rest);
    if (m) {
      const item = this.liveStatus().find((candidate) => candidate.id === m![1]);
      if (!item) return fail(404, "not_found", "Not found");
      if (method === "GET") return ok({ item: { ...this.statusSummary(item), ciphertext: item.ciphertext } });
      if (method === "DELETE") {
        if (item.authorUserId !== caller) return fail(403, "forbidden", "Only the author");
        this.statusItems.splice(this.statusItems.indexOf(item), 1);
        return ok({ status: { id: item.id, deleted: true } });
      }
    }
    return null;
  }
}
