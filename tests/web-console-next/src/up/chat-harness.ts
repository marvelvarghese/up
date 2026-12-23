/**
 * Devices for the messaging tests, in memory: a stand-in for the crypto worker
 * (sessions, prekey and normal messages, duplicates, identities) and the real
 * Messenger, MessageStore and MailboxSocket over the in-process fake server
 * (e2e/fake-up-server.ts), so a send meets the real device-list rule.
 *
 * The stand-in is NOT encryption: it is libsignal's observable behaviour
 * (a session from a bundle, the first messages typed as prekey messages, a
 * repeat refused as duplicate_message, an identity per address). The real
 * module is exercised end to end in e2e/chat.spec.ts.
 */
import { createHash } from "node:crypto";
import { toBase64, fromBase64 } from "@web-console-next/lib/up/base64";
import { MailboxSocket, type SocketLike } from "@web-console-next/lib/up/mailbox-socket";
import { memoryBackend, type MemoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore } from "@web-console-next/lib/up/message-store";
import { Messenger, type Address, type MessengerApi, type MessengerCrypto } from "@web-console-next/lib/up/messenger";
import type { PendingUploads } from "@web-console-next/lib/up/media/pending-uploads";
import { FakeUpServer, type Result } from "../../e2e/fake-up-server";

export const ASHA = "usr_000000000000000000000000000000aa";
export const BEN = "usr_000000000000000000000000000000b1";
export const CHIARA = "usr_000000000000000000000000000000c2";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown>,
  ) {
    super(code);
  }
}

export class CryptoFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const key = (address: Address) => `${address.name}.${address.deviceId}`;

interface Session {
  identity: Uint8Array;
  /** Still sending prekey messages: nothing received on this session yet. */
  prekey: boolean;
  sent: number;
  /** Which of this side's sessions its messages come from: a new prekey bundle starts a new one. */
  sid?: number;
  /** The peer's session the `seen` counters belong to. */
  peerSid?: number;
  seen: Set<number>;
}

/** libsignal's behaviour, as messaging sees it. */
export class FakeCrypto implements MessengerCrypto {
  readonly info: { identityKey: Uint8Array };
  readonly sessions = new Map<string, Session>();
  readonly trusted = new Map<string, Uint8Array>();
  /** Own sender keys by distributionId: iteration counter. */
  readonly ownSenderKeys = new Map<string, number>();
  /** Received sender keys by `${sender.name}.${sender.deviceId}:${distributionId}`: seen iterations. */
  readonly peerSenderKeys = new Map<string, Set<number>>();
  private sessionSerial = 0;
  decryptCalls = 0;
  groupEncryptCalls = 0;
  /** Make the next decrypts throw this code. */
  failDecrypt: string[] = [];
  /** Plaintexts held with the session state, as the worker keeps them (`holdAs`). */
  readonly held = new Map<string, Uint8Array>();
  releases: string[][] = [];

  constructor(
    readonly name: string,
    public deviceId: number,
    seed: number,
  ) {
    this.info = { identityKey: Uint8Array.from([0x05, ...Array.from({ length: 32 }, (_, i) => (seed * 31 + i) & 0xff)]) };
  }

  async processPreKeyBundle(bundle: Parameters<MessengerCrypto["processPreKeyBundle"]>[0]): Promise<void> {
    const trusted = this.trusted.get(key(bundle.address));
    if (trusted && toBase64(trusted) !== toBase64(bundle.identityKey)) throw new CryptoFailure("untrusted_identity");
    this.trusted.set(key(bundle.address), bundle.identityKey);
    this.sessions.set(key(bundle.address), { identity: bundle.identityKey, prekey: true, sent: 0, seen: new Set(), sid: ++this.sessionSerial });
  }

  async hasSession(remote: Address): Promise<boolean> {
    return this.sessions.has(key(remote));
  }

  async encrypt(remote: Address, plaintext: Uint8Array) {
    const session = this.sessions.get(key(remote));
    if (!session) throw new CryptoFailure("session_not_found");
    const body = new TextEncoder().encode(
      JSON.stringify({ from: this.name, device: this.deviceId, identity: toBase64(this.info.identityKey), n: ++session.sent, ...(session.sid ? { sid: session.sid } : {}), pt: toBase64(plaintext) }),
    );
    return { messageType: session.prekey ? 3 : 2, body };
  }

  async decrypt(remote: Address, message: { messageType: number; body: Uint8Array }, holdAs?: string): Promise<Uint8Array> {
    return this.holding(holdAs, () => this.decryptNow(remote, message));
  }

  async release(ids: string[]): Promise<void> {
    this.releases.push(ids);
    for (const id of ids) this.held.delete(id);
  }

  /** The worker's rule: a duplicate whose plaintext is still held answers with it. */
  private async holding(holdAs: string | undefined, decrypt: () => Promise<Uint8Array>): Promise<Uint8Array> {
    try {
      const plaintext = await decrypt();
      if (holdAs !== undefined) this.held.set(holdAs, plaintext);
      return plaintext;
    } catch (error) {
      const held = holdAs === undefined ? undefined : this.held.get(holdAs);
      if (held && error instanceof CryptoFailure && error.code === "duplicate_message") return held;
      throw error;
    }
  }

  private async decryptNow(remote: Address, message: { messageType: number; body: Uint8Array }): Promise<Uint8Array> {
    this.decryptCalls++;
    const forced = this.failDecrypt.shift();
    if (forced) throw new CryptoFailure(forced);
    let parsed: { identity: string; n: number; sid?: number; pt: string };
    try {
      parsed = JSON.parse(new TextDecoder().decode(message.body)) as typeof parsed;
    } catch {
      throw new CryptoFailure("invalid_message");
    }
    let session = this.sessions.get(key(remote));
    if (message.messageType === 3) {
      const identity = fromBase64(parsed.identity);
      const trusted = this.trusted.get(key(remote));
      if (trusted && toBase64(trusted) !== parsed.identity) throw new CryptoFailure("untrusted_identity");
      this.trusted.set(key(remote), identity);
      if (!session) {
        session = { identity, prekey: true, sent: 0, seen: new Set() };
        this.sessions.set(key(remote), session);
      }
    }
    if (!session) throw new CryptoFailure("session_not_found");
    // A message from a session the peer started afresh (a new prekey bundle) begins a new one here too, as
    // libsignal does: its counters start again. (This fake drops `prekey` on any receipt, so not only type 3.)
    if (parsed.sid !== undefined && session.peerSid !== undefined && session.peerSid !== parsed.sid) session.seen = new Set();
    if (parsed.sid !== undefined) session.peerSid = parsed.sid;
    if (session.seen.has(parsed.n)) throw new CryptoFailure("duplicate_message");
    session.seen.add(parsed.n);
    session.prekey = false;
    return fromBase64(parsed.pt);
  }

  async remoteIdentity(remote: Address) {
    return this.trusted.get(key(remote)) ?? null;
  }

  async trustIdentity(remote: Address, identityKey: Uint8Array) {
    this.trusted.set(key(remote), identityKey);
    return true;
  }

  async fingerprint(localId: Uint8Array, remoteId: Uint8Array, remoteIdentityKey: Uint8Array) {
    const mine = Buffer.concat([Buffer.from(localId), Buffer.from(this.info.identityKey)]).toString("hex");
    const theirs = Buffer.concat([Buffer.from(remoteId), Buffer.from(remoteIdentityKey)]).toString("hex");
    const digest = createHash("sha512").update([mine, theirs].sort().join("|")).digest();
    const display = Array.from(digest.subarray(0, 60), (byte) => String(byte % 10)).join("");
    return { display, scannable: new Uint8Array(digest.subarray(0, 40)) };
  }

  async createSenderKeyDistributionMessage(distributionId: string): Promise<Uint8Array> {
    const iter = this.ownSenderKeys.get(distributionId) ?? 0;
    this.ownSenderKeys.set(distributionId, iter);
    return new TextEncoder().encode(JSON.stringify({ distributionId, iter }));
  }

  async processSenderKeyDistributionMessage(sender: Address, message: Uint8Array): Promise<void> {
    let parsed: { distributionId: string; iter: number };
    try {
      parsed = JSON.parse(new TextDecoder().decode(message)) as typeof parsed;
    } catch {
      throw new CryptoFailure("invalid_message");
    }
    const skKey = `${key(sender)}:${parsed.distributionId}`;
    if (!this.peerSenderKeys.has(skKey)) this.peerSenderKeys.set(skKey, new Set());
  }

  async groupEncrypt(distributionId: string, plaintext: Uint8Array): Promise<Uint8Array> {
    this.groupEncryptCalls++;
    const iter = (this.ownSenderKeys.get(distributionId) ?? 0) + 1;
    this.ownSenderKeys.set(distributionId, iter);
    return new TextEncoder().encode(JSON.stringify({ distributionId, iter, pt: toBase64(plaintext) }));
  }

  async groupDecrypt(sender: Address, ciphertext: Uint8Array, holdAs?: string): Promise<Uint8Array> {
    return this.holding(holdAs, () => this.groupDecryptNow(sender, ciphertext));
  }

  private async groupDecryptNow(sender: Address, ciphertext: Uint8Array): Promise<Uint8Array> {
    this.decryptCalls++;
    const forced = this.failDecrypt.shift();
    if (forced) throw new CryptoFailure(forced);
    let parsed: { distributionId: string; iter: number; pt: string };
    try {
      parsed = JSON.parse(new TextDecoder().decode(ciphertext)) as typeof parsed;
    } catch {
      throw new CryptoFailure("invalid_message");
    }
    const skKey = `${key(sender)}:${parsed.distributionId}`;
    const seen = this.peerSenderKeys.get(skKey);
    if (!seen) throw new CryptoFailure("no_sender_key");
    if (seen.has(parsed.iter)) throw new CryptoFailure("duplicate_message");
    seen.add(parsed.iter);
    return fromBase64(parsed.pt);
  }
}

/** The messaging API over the fake server, throwing the SDK's way. */
export function apiFor(server: FakeUpServer, userId: string): MessengerApi & { calls: string[] } {
  const calls: string[] = [];
  const unwrap = (result: Result | "network" | null): never | unknown => {
    if (result === "network") throw new TypeError("Failed to fetch");
    if (!result) throw new ApiError(404, "not_found", {});
    if ("error" in result) throw new ApiError(result.status, result.error.code, result.error.details);
    return result.data;
  };
  const route = (method: string, rest: string, body?: unknown, query = new URLSearchParams(), idempotencyKey: string | null = null) => {
    calls.push(`${method} ${rest}`);
    return unwrap(server.route(userId, method, rest, query, body, idempotencyKey));
  };
  return {
    calls,
    createConversation: async (body) => route("POST", "/conversations", body) as never,
    getConversation: async (id) => route("GET", `/conversations/${id}`) as never,
    listConversations: async () => ({ ...(route("GET", "/conversations") as { conversations: never[] }), cursor: null }),
    updateConversationMembers: async (id, body) => route("PUT", `/conversations/${id}/members`, body) as never,
    updateConversationRoles: async (id, body) => route("PUT", `/conversations/${id}/roles`, body) as never,
    groupInvites: {
      get: async (id) => (route("GET", `/conversations/${id}/invite`) as { invite: never }).invite,
      reset: async (id) => (route("PUT", `/conversations/${id}/invite`, {}) as { invite: never }).invite,
      remove: async (id) => {
        route("DELETE", `/conversations/${id}/invite`);
      },
      join: async (id, token) => route("POST", `/conversations/${id}/join`, { token }) as never,
    },
    fetchPreKeyBundles: async (target, exclude) =>
      route("GET", `/members/${target}/prekey-bundles`, undefined, new URLSearchParams(exclude ? { excludeDevice: exclude } : {})) as never,
    sendMessage: async (conversationId, body, idempotencyKey) =>
      route("POST", `/conversations/${conversationId}/messages`, body, undefined, idempotencyKey) as never,
    setConversationMute: async (conversationId, until) => {
      route("PUT", `/conversations/${conversationId}/mute`, { until });
    },
    listConversationMutes: async () => (route("GET", "/conversation-mutes") as { mutes: { conversationId: string; until: string }[] }).mutes,
  };
}

/** A WebSocket to the fake server's Mailbox, delivering frames on the next tick like a network would. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: string[] = [];
  private onFrame: ((text: string) => void) | null = null;

  constructor(server: FakeUpServer, deviceId: string, protocols: string[]) {
    const peer = {
      send: (text: string) => setTimeout(() => this.onmessage?.({ data: text }), 0),
      close: (code: number) => {
        this.readyState = 3;
        setTimeout(() => this.onclose?.({ code }), 0);
      },
    };
    this.onFrame = server.connect(deviceId, protocols, peer);
    this.readyState = this.onFrame ? 1 : 3;
    if (!this.onFrame) setTimeout(() => this.onclose?.({ code: 1011 }), 0);
  }

  send(data: string): void {
    this.sent.push(data);
    this.onFrame?.(data);
  }

  close(code = 1000): void {
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code }), 0);
  }
}

export interface TestDevice {
  userId: string;
  deviceId: string;
  deviceNumber: number;
  crypto: FakeCrypto;
  backend: MemoryBackend;
  store: MessageStore;
  messenger: Messenger;
  api: ReturnType<typeof apiFor>;
  socket: MailboxSocket | null;
  sockets: FakeSocket[];
  prekeyMessages: number;
}

let seed = 1;
let clock = Date.parse("2026-12-10T10:00:00.000Z");
export const tick = () => (clock += 1000);
/** Move every test device's clock on. */
export const advance = (ms: number) => (clock += ms);
/** The test devices' clock, without moving it. */
export const clockNow = () => clock;

const live: TestDevice[] = [];

/** Stop every socket and messenger the tests started (their timers would keep Jest alive). */
export function stopAll(): void {
  for (const device of live.splice(0)) {
    device.socket?.stop();
    device.messenger.stop();
  }
}

export async function addDevice(
  server: FakeUpServer,
  userId: string,
  options: { connect?: boolean; sameIdentityAs?: TestDevice; uploads?: PendingUploads; onStorage?: (failure: string | null) => void } = {},
): Promise<TestDevice> {
  const crypto = new FakeCrypto(userId, 1, seed++);
  if (options.sameIdentityAs) crypto.info.identityKey.set(options.sameIdentityAs.crypto.info.identityKey);
  const registered = server.registerDevice(userId, {
    registrationId: 1000 + seed,
    identityKey: toBase64(crypto.info.identityKey),
    name: "Test",
    signedPreKey: { keyId: 1, publicKey: "AA==", signature: "AA==" },
    kyberLastResortPreKey: { keyId: 2, publicKey: "AA==", signature: "AA==" },
    oneTimePreKeys: [{ keyId: 3, publicKey: "AA==" }],
    kyberOneTimePreKeys: [{ keyId: 4, publicKey: "AA==", signature: "AA==" }],
    replaceIdentity: !options.sameIdentityAs,
  }) as { data: { device: { id: string; deviceNumber: number } } };
  const { id: deviceId, deviceNumber } = registered.data.device;
  crypto.deviceId = deviceNumber;
  const backend = memoryBackend();
  const store = await MessageStore.open(backend, `test.${userId}.${deviceId}`);
  const api = apiFor(server, userId);
  const device: TestDevice = {
    userId,
    deviceId,
    deviceNumber,
    crypto,
    backend,
    store,
    api,
    socket: null,
    sockets: [],
    prekeyMessages: 0,
    messenger: null as unknown as Messenger,
  };
  device.messenger = new Messenger({
    userId,
    deviceId,
    deviceNumber,
    crypto,
    api,
    store,
    now: () => tick(),
    nameOf: (id) => (id === BEN ? "Ben" : id === ASHA ? "Asha" : "Someone"),
    onPreKeyMessage: () => {
      device.prekeyMessages++;
    },
    retryDelayMs: () => 5,
    ...(options.uploads ? { uploads: options.uploads } : {}),
    ...(options.onStorage ? { onStorage: options.onStorage } : {}),
  });
  live.push(device);
  if (options.connect !== false) connect(server, device);
  return device;
}

export function connect(server: FakeUpServer, device: TestDevice): MailboxSocket {
  const socket = new MailboxSocket({
    createTicket: async () => {
      const result = server.createTicket(device.userId, device.deviceId);
      if ("error" in result) throw new ApiError(result.status, result.error.code, {});
      return result.data as { ticket: string };
    },
    protocols: (ticket) => ["up.v1", `up.ticket.${ticket}`],
    openSocket: (protocols) => {
      const socket = new FakeSocket(server, device.deviceId, protocols);
      device.sockets.push(socket);
      return socket;
    },
    onEnvelope: (envelope) => device.messenger.receive(envelope),
    onEphemeral: (envelope) => void device.messenger.receiveEphemeral(envelope),
    onConnected: () => device.messenger.pump(),
    ackDelayMs: 0,
    random: () => 0,
  });
  device.socket = socket;
  socket.start();
  return socket;
}

/** Let timers, sockets and the outbox run until nothing changes. */
export async function settle(devices: TestDevice[], rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    await Promise.all(devices.map((device) => device.messenger.idle()));
  }
}

export async function thread(device: TestDevice, conversationId: string) {
  return device.store.page(conversationId, null, 1000);
}
