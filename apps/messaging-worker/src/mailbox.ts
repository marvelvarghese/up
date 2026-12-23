import { closeReason, emitMetric } from "./metrics.js";
import {
  MAILBOX_CLOSE_CODES,
  MAILBOX_FRAME_VERSION,
  MAILBOX_PING_FRAME,
  MAILBOX_PONG_FRAME,
  MAILBOX_SUBPROTOCOL,
  MESSAGING_LIMITS,
} from "@saas/contracts/messaging";
import type { EphemeralEnvelope, MailboxServerFrame, ReceivedEnvelope } from "@saas/contracts/messaging";
import { CALL_PUSH_LIMITS } from "@saas/contracts/messaging";

// The Mailbox Durable Object: one per device (up-messenger UP3).
//
// It is the ONLY place an envelope is ever stored and the only writer of
// envelopes. messaging-worker authorises a request and then calls the
// recipient device's Mailbox, which
//   - stores the envelope in its own SQLite database,
//   - pushes it down the device's WebSocket if one is open,
//   - sends what is stored, oldest first, when a socket opens: a page at a
//     time, the next page as the device acknowledges the last (HD-9),
//   - keeps each sender to a share of its space (HD-9),
//   - deletes an envelope when the device acks it,
//   - drops anything older than thirty days from an alarm.
//
// CIPHERTEXT IS OPAQUE. The bytes are stored as a BLOB and handed back
// exactly; nothing here reads, logs or measures them beyond their length.
// This file has no `console` call on purpose.
//
// NOTHING LIVES IN MEMORY. The runtime may evict this object between any two
// events while its socket stays connected (the WebSocket Hibernation API), so
// every fact is in SQLite or on the socket itself, and each handler works from
// a freshly constructed object. The tests construct a new instance for every
// event to hold this to its word.
//
// ONE THING AT A TIME. A Durable Object runs one event at a time and its SQL
// is synchronous, so "store, then push" and "read the last id, write the next"
// cannot interleave with another delivery. That is what makes envelope ids
// strictly increasing and a socket's frames ordered.

/** Origin of the worker-to-mailbox calls. Never leaves the Worker. */
export const MAILBOX_ORIGIN = "https://mailbox.internal";

/** Outstanding (unused, unexpired) socket tickets one mailbox keeps. */
const MAX_OUTSTANDING_TICKETS = 8;

const RETENTION_MS = MESSAGING_LIMITS.envelopeRetentionDays * 86_400_000;

const WS_OPEN = 1;
/** How long a send's key is remembered: a client repeats an unanswered send within minutes, not days. */
export const SEND_KEY_WINDOW_MS = 86_400_000;

// ── The worker-to-mailbox protocol (JSON over the stub's fetch) ──

export interface DeliverRequest {
  /** `cnv_…` */
  conversationId: string;
  senderUserId: string;
  /** `dev_…` */
  senderDeviceId: string;
  /** 1..127: the sending device's libsignal device id. */
  senderDeviceNumber: number;
  type: number;
  /** Canonical base64: validated by the worker before it gets here. */
  ciphertext: string;
  /** The send's timestamp, epoch milliseconds: the same for every copy of a message. */
  sentAt: number;
  /** Push to an open socket and store nothing. */
  ephemeral: boolean;
  /**
   * The send this copy belongs to: the sending device and the request's
   * Idempotency-Key (up-messenger UP-11). A second delivery with the same key
   * within SEND_KEY_WINDOW_MS stores and pushes nothing and answers the first
   * one's id, so a repeated send never hands this device a ciphertext twice.
   * This replaces the edge's KV idempotency store on the send route.
   */
  sendKey?: string;
  /**
   * The send starts a call and this device belongs to the person called
   * (up-calls CL-4). If no socket is open, the mailbox says whether a call
   * push may be sent for it (see `callPush` below).
   */
  call?: boolean;
}

export interface DeliverResponse {
  /** `env_…`, or null for an ephemeral envelope. */
  id: string | null;
  /** True when the envelope was pushed straight to at least one open WebSocket. */
  deliveredLive?: boolean;
  /**
   * Only for a delivery marked `call` that reached no open socket: true when
   * this sender is still within its allowance of call pushes to this device
   * (CALL_PUSH_LIMITS), false when it has used it up and the device gets the
   * ordinary push instead. The times are kept here, in the device's own
   * mailbox, for the length of the window and no longer.
   */
  callPush?: boolean;
}

export interface StoreTicketRequest {
  /** SHA-256 of the ticket, hex. The ticket itself never reaches the mailbox. */
  hash: string;
  userId: string;
  orgId: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface AckRequest {
  /** `env_…` ids. */
  ids: string[];
}

export interface AckResponse {
  acked: number;
}

export interface RevokeResponse {
  closedSockets: number;
  deletedEnvelopes: number;
}

/** Headers of the socket upgrade the worker forwards. */
export const MAILBOX_HEADERS = {
  ticketHash: "x-mailbox-ticket-hash",
  userId: "x-mailbox-user-id",
  orgId: "x-mailbox-org-id",
  deviceId: "x-mailbox-device-id",
} as const;

interface EnvelopeRow extends Record<string, SqlStorageValue> {
  id: string;
  conversation_id: string;
  sender_user_id: string;
  sender_device_id: string;
  sender_device_number: number;
  type: number;
  ciphertext: ArrayBuffer;
  received_at: number;
}

interface SocketAttachment {
  deviceId: string;
  connectedAt: number;
  /** The id of the last envelope sent down this socket; "" before the first. */
  sentThrough?: string;
}

/** Worker-to-mailbox: may this device, as a sender, have `count` more packets bridged this minute? */
export interface SpendRequest {
  count: number;
  limit: number;
  windowSec: number;
}

export interface SpendResponse {
  allowed: boolean;
}

// ── Bytes ───────────────────────────────────────────────────

function base64ToBytes(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  // In chunks: a 64 KiB argument list is more than some engines accept.
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function refused(status: number, code: string): Response {
  return Response.json({ error: code }, { status });
}

const ENVELOPE_PUBLIC_ID_RE = /^env_[0-9a-f]{32}$/;

function toReceived(row: EnvelopeRow): ReceivedEnvelope {
  return {
    id: `env_${row.id}`,
    conversationId: row.conversation_id,
    senderUserId: row.sender_user_id,
    senderDeviceId: row.sender_device_id,
    senderDeviceNumber: Number(row.sender_device_number),
    type: Number(row.type),
    ciphertext: bytesToBase64(row.ciphertext),
    receivedAt: new Date(Number(row.received_at)).toISOString(),
  };
}

export class Mailbox {
  private readonly sql: SqlStorage;

  constructor(
    private readonly state: DurableObjectState,
    _env: unknown,
  ) {
    this.sql = state.storage.sql;
    this.ensureSchema();
    // A keepalive is answered by the runtime itself, so a ping never wakes a
    // hibernating mailbox.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(MAILBOX_PING_FRAME, MAILBOX_PONG_FRAME));
  }

  private ensureSchema(): void {
    // ids are 32 lowercase hex characters: text order is arrival order.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS envelopes (
      id                    TEXT    PRIMARY KEY,
      conversation_id       TEXT    NOT NULL,
      sender_user_id        TEXT    NOT NULL,
      sender_device_id      TEXT    NOT NULL,
      sender_device_number  INTEGER NOT NULL,
      type                  INTEGER NOT NULL,
      ciphertext            BLOB    NOT NULL,
      received_at           INTEGER NOT NULL
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS envelopes_received_at_idx ON envelopes (received_at)");
    // HD-9: each envelope's size, for the byte caps, and an index that answers
    // "how much has this sender waiting here" without reading a ciphertext.
    const columns = this.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('envelopes')").toArray();
    if (!columns.some((column) => column.name === "size")) {
      this.sql.exec("ALTER TABLE envelopes ADD COLUMN size INTEGER NOT NULL DEFAULT 0");
      this.sql.exec("UPDATE envelopes SET size = length(ciphertext)");
    }
    this.sql.exec("CREATE INDEX IF NOT EXISTS envelopes_sender_idx ON envelopes (sender_user_id, id, size)");
    // A ticket is kept as its hash, bound to who asked for it, until it is
    // used once or expires.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tickets (
      hash        TEXT    PRIMARY KEY,
      user_id     TEXT    NOT NULL,
      org_id      TEXT    NOT NULL,
      expires_at  INTEGER NOT NULL
    )`);
    // Two facts that must outlive the rows they are about: the last envelope
    // id handed out (acked rows are deleted, ids must still never repeat or
    // go backwards) and whether the device was revoked.
    this.sql.exec("CREATE TABLE IF NOT EXISTS mailbox_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    // The sends already delivered here, by key, for a day: a repeat answers the
    // same id instead of storing a second copy (UP-11).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS send_keys (
      key          TEXT    PRIMARY KEY,
      envelope_id  TEXT    NOT NULL,
      at           INTEGER NOT NULL
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS send_keys_at_idx ON send_keys (at)");
    // up-calls CL-4: when each member last caused a call push to this device,
    // for the length of the allowance's window: how one person is kept from
    // making a closed phone ring without end.
    this.sql.exec("CREATE TABLE IF NOT EXISTS call_pushes (sender_user_id TEXT NOT NULL, at INTEGER NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS call_pushes_at_idx ON call_pushes (at)");
  }

  /** Whether `sender` may cause one more call push to this device now; if so, it is counted. */
  private allowCallPush(sender: string, now: number): boolean {
    const since = now - CALL_PUSH_LIMITS.windowSeconds * 1000;
    this.sql.exec("DELETE FROM call_pushes WHERE at < ?", since);
    const used = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM call_pushes WHERE sender_user_id = ?", sender).toArray()[0]?.n ?? 0;
    if (used >= CALL_PUSH_LIMITS.perSenderPerWindow) return false;
    this.sql.exec("INSERT INTO call_pushes (sender_user_id, at) VALUES (?, ?)", sender, now);
    return true;
  }

  private readState(key: string): string | null {
    const rows = this.sql.exec<{ value: string }>("SELECT value FROM mailbox_state WHERE key = ?", key).toArray();
    return rows[0]?.value ?? null;
  }

  private writeState(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO mailbox_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  private get revoked(): boolean {
    return this.readState("revoked_at") !== null;
  }

  // ── Entry points ──────────────────────────────────────────

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/socket" && request.method === "GET") return this.openSocket(request);
    if (request.method !== "POST") return refused(405, "method_not_allowed");

    if (pathname === "/revoke") return this.revoke();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return refused(400, "invalid_body");
    }
    switch (pathname) {
      case "/deliver":
        return this.deliver(body as DeliverRequest);
      case "/acks":
        return json({ acked: this.ack((body as AckRequest).ids) } satisfies AckResponse);
      case "/tickets":
        return this.storeTicket(body as StoreTicketRequest);
      case "/spend":
        return this.spend(body as SpendRequest);
      default:
        return refused(404, "not_found");
    }
  }

  // ── Delivery ──────────────────────────────────────────────

  private async deliver(input: DeliverRequest): Promise<Response> {
    // A revoked device takes nothing, ever again. This is what a send that
    // was validated a moment before the revocation runs into.
    if (this.revoked) return refused(410, "revoked");

    if (input.ephemeral) {
      const envelope: EphemeralEnvelope = {
        conversationId: input.conversationId,
        senderUserId: input.senderUserId,
        senderDeviceId: input.senderDeviceId,
        senderDeviceNumber: input.senderDeviceNumber,
        type: input.type,
        ciphertext: input.ciphertext,
        sentAt: new Date(input.sentAt).toISOString(),
      };
      // Nobody listening means nobody is told. Nothing is written.
      this.push({ v: MAILBOX_FRAME_VERSION, type: "ephemeral", envelope });
      return json({ id: null } satisfies DeliverResponse);
    }

    if (input.sendKey) {
      this.sql.exec("DELETE FROM send_keys WHERE at <= ?", Date.now() - SEND_KEY_WINDOW_MS);
      const seen = this.sql
        .exec<{ envelope_id: string }>("SELECT envelope_id FROM send_keys WHERE key = ?", input.sendKey)
        .toArray()[0];
      if (seen) return json({ id: seen.envelope_id, deliveredLive: true } satisfies DeliverResponse);
    }

    const id = this.nextEnvelopeId(input.sentAt);
    if (input.sendKey) {
      this.sql.exec("INSERT INTO send_keys (key, envelope_id, at) VALUES (?, ?, ?)", input.sendKey, `env_${id}`, Date.now());
    }
    const bytes = base64ToBytes(input.ciphertext);
    this.sql.exec(
      `INSERT INTO envelopes
         (id, conversation_id, sender_user_id, sender_device_id, sender_device_number, type, ciphertext, received_at, size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.conversationId,
      input.senderUserId,
      input.senderDeviceId,
      input.senderDeviceNumber,
      input.type,
      bytes,
      input.sentAt,
      bytes.byteLength,
    );
    this.enforceCaps(input.senderUserId);

    // Stored first, pushed second: if the push fails or nobody is connected,
    // the envelope is still there for the next connection. It goes down a
    // socket now only if that socket has been sent everything before it;
    // otherwise it waits its turn in the backlog.
    const pushed = this.pumpAll(id);

    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(input.sentAt + RETENTION_MS);
    }
    const live = pushed > 0;
    // A call for a device with no socket open: may its phone be rung by a push?
    const callPush = input.call && !live ? { callPush: this.allowCallPush(input.senderUserId, Date.now()) } : {};
    return json({ id: `env_${id}`, deliveredLive: live, ...callPush } satisfies DeliverResponse);
  }

  /**
   * The caps (HD-9), after a store. First the sender's own share, by count
   * and by bytes: past it THEIR oldest go, so a member who floods a mailbox
   * loses their own mail and nobody else's. Then the mailbox as a whole: past
   * it the oldest go, whoever sent them. The newest are always kept.
   */
  private enforceCaps(senderUserId: string): void {
    this.sql.exec(
      `DELETE FROM envelopes WHERE id IN (
         SELECT id FROM envelopes WHERE sender_user_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?)`,
      senderUserId,
      MESSAGING_LIMITS.maxPendingEnvelopesPerSender,
    );
    this.trimBytes("WHERE sender_user_id = ?", [senderUserId], MESSAGING_LIMITS.maxPendingBytesPerSender);
    this.sql.exec(
      "DELETE FROM envelopes WHERE id IN (SELECT id FROM envelopes ORDER BY id DESC LIMIT -1 OFFSET ?)",
      MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox,
    );
    this.trimBytes("", [], MESSAGING_LIMITS.maxPendingBytesPerMailbox);
  }

  /** Drop the oldest envelopes of `scope` until what is left is within `maxBytes`. */
  private trimBytes(scope: string, bindings: unknown[], maxBytes: number): void {
    const total = Number(this.sql.exec<{ n: number | null }>(`SELECT SUM(size) AS n FROM envelopes ${scope}`, ...bindings).one().n ?? 0);
    if (total <= maxBytes) return;
    // Newest first, keep while the running total fits; everything older goes.
    let kept = 0;
    let cut: string | null = null;
    for (const row of this.sql.exec<{ id: string; size: number }>(`SELECT id, size FROM envelopes ${scope} ORDER BY id DESC`, ...bindings)) {
      kept += Number(row.size);
      if (kept > maxBytes) {
        cut = row.id;
        break;
      }
    }
    if (cut === null) return;
    this.sql.exec(`DELETE FROM envelopes ${scope ? `${scope} AND` : "WHERE"} id <= ?`, ...bindings, cut);
  }

  /**
   * The bridge budget of this device as a SENDER (HD-9): a token bucket kept
   * with the mailbox, so it holds whoever carries the packets and whichever
   * Worker instance asks. All or nothing: `count` packets are allowed
   * together or not at all.
   */
  private spend(input: SpendRequest): Response {
    if (this.revoked) return refused(410, "revoked");
    const { count, limit, windowSec } = input;
    if (!Number.isInteger(count) || count < 1 || !(limit > 0) || !(windowSec > 0)) return refused(400, "invalid_request");
    const now = Date.now() / 1000;
    let tokens = limit;
    let at = now;
    try {
      const saved = JSON.parse(this.readState("bridge_bucket") ?? "null") as { t?: unknown; r?: unknown } | null;
      if (saved && typeof saved.t === "number" && typeof saved.r === "number") {
        tokens = saved.t;
        at = saved.r;
      }
    } catch {
      // A bucket that cannot be read starts full.
    }
    tokens = Math.min(limit, tokens + Math.max(0, now - at) * (limit / windowSec));
    const allowed = tokens >= count;
    if (allowed) tokens -= count;
    this.writeState("bridge_bucket", JSON.stringify({ t: tokens, r: now }));
    return json({ allowed } satisfies SpendResponse);
  }

  /**
   * The next envelope id: 12 hex characters of the timestamp, then 20 random
   * ones. If that would not be greater than the last id handed out (two
   * envelopes in one millisecond, or a clock that stepped back), it is the
   * last id plus one instead. So ids only ever go up, and they say nothing
   * about how many envelopes this device has received.
   */
  private nextEnvelopeId(now: number): string {
    const random = new Uint8Array(10);
    crypto.getRandomValues(random);
    let candidate = Math.max(0, Math.floor(now)).toString(16).padStart(12, "0") + hex(random);
    const last = this.readState("last_envelope_id");
    if (last !== null && candidate <= last) {
      candidate = (BigInt(`0x${last}`) + 1n).toString(16).padStart(32, "0");
    }
    this.writeState("last_envelope_id", candidate);
    return candidate;
  }

  private openSockets(): WebSocket[] {
    return this.state.getWebSockets().filter((socket) => socket.readyState === WS_OPEN);
  }

  /**
   * Send a socket the next envelopes it has not been sent, oldest first, while
   * fewer than a page of what it WAS sent is still unacknowledged (HD-9). So a
   * device that reconnects to a long backlog gets a page, and each further
   * page as it acknowledges the one before, instead of everything in one go.
   * Returns the id of the last envelope this socket has now been sent.
   */
  private pump(socket: WebSocket): string {
    const attachment = (socket.deserializeAttachment() as SocketAttachment | null) ?? { deviceId: "", connectedAt: Date.now() };
    let sentThrough = attachment.sentThrough ?? "";
    const outstanding = sentThrough
      ? Number(this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM envelopes WHERE id <= ?", sentThrough).one().n)
      : 0;
    const room = MESSAGING_LIMITS.backlogPageSize - outstanding;
    if (room <= 0) return sentThrough;
    let sent = 0;
    for (const row of this.sql.exec<EnvelopeRow>("SELECT * FROM envelopes WHERE id > ? ORDER BY id LIMIT ?", sentThrough, room)) {
      try {
        socket.send(JSON.stringify({ v: MAILBOX_FRAME_VERSION, type: "envelope", envelope: toReceived(row) } satisfies MailboxServerFrame));
      } catch {
        // The socket is gone; what was not sent stays stored for the next one.
        break;
      }
      sentThrough = row.id;
      sent += 1;
    }
    if (sent > 0) socket.serializeAttachment({ ...attachment, sentThrough } satisfies SocketAttachment);
    return sentThrough;
  }

  /** `pump` every open socket; how many of them have now been sent envelope `id`. */
  private pumpAll(id?: string): number {
    let reached = 0;
    for (const socket of this.openSockets()) {
      const sentThrough = this.pump(socket);
      if (id !== undefined && sentThrough >= id) reached += 1;
    }
    return reached;
  }

  /** Send a frame to the device's socket, if it has one. Never throws. */
  private push(frame: MailboxServerFrame): number {
    const text = JSON.stringify(frame);
    let sent = 0;
    for (const socket of this.openSockets()) {
      try {
        socket.send(text);
        sent += 1;
      } catch {
        // A socket that died between the check and the send. The envelope is
        // stored; the next connection gets it.
      }
    }
    return sent;
  }

  // ── Acks ──────────────────────────────────────────────────

  /** Delete the named envelopes. Unknown and malformed ids are ignored. */
  private ack(ids: unknown): number {
    if (!Array.isArray(ids)) return 0;
    const wanted = ids
      .filter((id): id is string => typeof id === "string" && ENVELOPE_PUBLIC_ID_RE.test(id))
      .slice(0, MESSAGING_LIMITS.maxAckIds)
      .map((id) => id.slice(4));
    if (wanted.length === 0) return 0;
    // One JSON parameter: SQLite here binds at most 100 values a statement.
    const gone = this.sql
      .exec<{ id: string; received_at: number }>(
        "DELETE FROM envelopes WHERE id IN (SELECT value FROM json_each(?)) RETURNING id, received_at",
        JSON.stringify(wanted),
      )
      .toArray();
    // Room for the next page of a backlog, on whichever socket was waiting.
    if (gone.length > 0) this.pumpAll();
    if (gone.length > 0) {
      // Delivery health (HD-4): how long envelopes waited between the send
      // and the device's acknowledgement. Counts and durations only.
      const now = Date.now();
      const waits = gone.map((row) => Math.max(0, now - Number(row.received_at)));
      emitMetric("delivery", {
        acked: gone.length,
        latency_ms_max: Math.max(...waits),
        latency_ms_sum: waits.reduce((a, b) => a + b, 0),
      });
    }
    return gone.length;
  }

  // ── Socket tickets ────────────────────────────────────────

  private storeTicket(input: StoreTicketRequest): Response {
    if (this.revoked) return refused(410, "revoked");
    this.sql.exec("DELETE FROM tickets WHERE expires_at <= ?", Date.now());
    this.sql.exec(
      "INSERT INTO tickets (hash, user_id, org_id, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING",
      input.hash,
      input.userId,
      input.orgId,
      input.expiresAt,
    );
    this.sql.exec(
      "DELETE FROM tickets WHERE hash IN (SELECT hash FROM tickets ORDER BY expires_at DESC LIMIT -1 OFFSET ?)",
      MAX_OUTSTANDING_TICKETS,
    );
    return new Response(null, { status: 204 });
  }

  /** True exactly once per ticket: the row is deleted by the statement that finds it. */
  private redeemTicket(hash: string, userId: string, orgId: string): boolean {
    return (
      this.sql
        .exec(
          "DELETE FROM tickets WHERE hash = ? AND user_id = ? AND org_id = ? AND expires_at > ? RETURNING hash",
          hash,
          userId,
          orgId,
          Date.now(),
        )
        .toArray().length === 1
    );
  }

  // ── The socket ────────────────────────────────────────────

  private openSocket(request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      emitMetric("socket", { event: "refused", reason: "upgrade_required" });
      return refused(426, "upgrade_required");
    }
    if (this.revoked) {
      emitMetric("socket", { event: "refused", reason: "revoked" });
      return refused(410, "revoked");
    }

    const hash = request.headers.get(MAILBOX_HEADERS.ticketHash);
    const userId = request.headers.get(MAILBOX_HEADERS.userId);
    const orgId = request.headers.get(MAILBOX_HEADERS.orgId);
    const deviceId = request.headers.get(MAILBOX_HEADERS.deviceId);
    if (!hash || !userId || !orgId || !deviceId || !this.redeemTicket(hash, userId, orgId)) {
      emitMetric("socket", { event: "refused", reason: "invalid_ticket" });
      return refused(401, "invalid_ticket");
    }

    // One live socket per device: the newcomer replaces whatever was there.
    for (const old of this.state.getWebSockets()) {
      try {
        old.close(MAILBOX_CLOSE_CODES.REPLACED, "replaced by a newer connection");
      } catch {
        // already closed
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ deviceId, connectedAt: Date.now() } satisfies SocketAttachment);

    // What is stored, oldest first, before anything that arrives later: the
    // first page now, the rest as the device acknowledges (`pump`). A
    // delivery that lands meanwhile is stored and takes its turn after the
    // backlog, never inside it.
    const backlog = this.sql
      .exec<{ n: number; oldest: number | null }>("SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM envelopes")
      .one();
    const pending = Number(backlog.n);
    emitMetric("socket", { event: "open" });
    emitMetric("backlog", {
      pending,
      oldest_seconds: backlog.oldest === null ? 0 : Math.max(0, (Date.now() - Number(backlog.oldest)) / 1000),
    });
    this.sendTo(server, { v: MAILBOX_FRAME_VERSION, type: "hello", deviceId, pending });
    this.pump(server);

    return new Response(null, {
      status: 101,
      webSocket: client,
      // The ticket came in as a subprotocol too; only this one is echoed.
      headers: { "sec-websocket-protocol": MAILBOX_SUBPROTOCOL },
    });
  }

  private sendTo(socket: WebSocket, frame: MailboxServerFrame): void {
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // The socket is gone; whatever was stored stays stored.
    }
  }

  /** A frame from the device. Called by the runtime, waking the object if it slept. */
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") {
      this.sendTo(socket, { v: 1, type: "error", code: "invalid_frame", message: "Frames are JSON text" });
      return;
    }
    if (message.length > MESSAGING_LIMITS.maxClientFrameLength) {
      this.sendTo(socket, { v: 1, type: "error", code: "frame_too_large", message: "Frame too large" });
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(message);
    } catch {
      frame = null;
    }
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
      this.sendTo(socket, { v: 1, type: "error", code: "invalid_frame", message: "Frames are JSON objects" });
      return;
    }
    const { v, type, ids } = frame as { v?: unknown; type?: unknown; ids?: unknown };
    if (v !== MAILBOX_FRAME_VERSION) {
      this.sendTo(socket, { v: 1, type: "error", code: "unsupported_version", message: "Only v 1 is spoken here" });
      return;
    }
    if (type === "ack" && Array.isArray(ids) && ids.length <= MESSAGING_LIMITS.maxAckIds) {
      this.ack(ids);
      return;
    }
    if (type === "ping") {
      // A ping spelled differently from MAILBOX_PING_FRAME ends up here.
      this.sendTo(socket, { v: 1, type: "pong" });
      return;
    }
    this.sendTo(socket, { v: 1, type: "error", code: "invalid_frame", message: "Unknown frame" });
  }

  /**
   * The device's Close frame arrived: either it closed first, or it is
   * answering a close this object started (replaced, revoked). Finish the
   * handshake either way. Nothing else to clean up: there is no state here.
   */
  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    const opened = (socket.deserializeAttachment() as SocketAttachment | null)?.connectedAt;
    emitMetric("socket", {
      event: "close",
      reason: code === MAILBOX_CLOSE_CODES.REPLACED ? "replaced" : closeReason(code),
      code,
      ...(typeof opened === "number" ? { seconds: (Date.now() - opened) / 1000 } : {}),
    });
    try {
      socket.close(code, reason);
    } catch {
      try {
        // 1005 and 1006 are not codes an endpoint may send.
        socket.close(1000, "closed");
      } catch {
        // already closed
      }
    }
  }

  webSocketError(socket: WebSocket): void {
    emitMetric("socket", { event: "error" });
    try {
      socket.close(1011, "socket error");
    } catch {
      // already closed
    }
  }

  // ── Revocation ────────────────────────────────────────────

  /**
   * The device was revoked: close its socket, delete everything, and refuse
   * every later delivery, ticket and connection. Idempotent.
   */
  private async revoke(): Promise<Response> {
    let closedSockets = 0;
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.close(MAILBOX_CLOSE_CODES.REVOKED, "device revoked");
        closedSockets += 1;
      } catch {
        // already closed
      }
    }
    const deletedEnvelopes = this.sql.exec("DELETE FROM envelopes RETURNING id").toArray().length;
    this.sql.exec("DELETE FROM tickets");
    this.sql.exec("DELETE FROM send_keys");
    this.sql.exec("DELETE FROM call_pushes");
    if (!this.revoked) this.writeState("revoked_at", String(Date.now()));
    await this.state.storage.deleteAlarm();
    return json({ closedSockets, deletedEnvelopes } satisfies RevokeResponse);
  }

  // ── Expiry ────────────────────────────────────────────────

  /** Drop what nobody collected in thirty days, then sleep until the next envelope is due. */
  async alarm(): Promise<void> {
    const now = Date.now();
    this.sql.exec("DELETE FROM envelopes WHERE received_at <= ?", now - RETENTION_MS);
    this.sql.exec("DELETE FROM tickets WHERE expires_at <= ?", now);
    const oldest = this.sql.exec<{ at: number | null }>("SELECT MIN(received_at) AS at FROM envelopes").one().at;
    if (oldest !== null) await this.state.storage.setAlarm(Number(oldest) + RETENTION_MS);
  }
}
