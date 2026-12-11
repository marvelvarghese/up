/**
 * This device's live connection to its Mailbox (frame protocol v1,
 * `packages/contracts/src/messaging.ts`).
 *
 *   ticket   POST …/devices/{dev}/socket-tickets, used at once, never stored
 *   open     new WebSocket(url, ["up.v1", "up.ticket.<ticket>"])
 *   hello    → send {"v":1,"type":"ping"} at once (the contract asks for it),
 *              then every 25 s; no pong within 10 s and the socket is dropped
 *   envelope → handed to `onEnvelope`; its id is acked ONLY after that
 *              resolves, i.e. after the message is durably stored. A handler
 *              that rejects leaves the envelope un-acked: the Mailbox sends it
 *              again on the next connection.
 *   close    4001: another connection of this device took over (state
 *              "replaced", no reconnect until asked); 4002: the device was
 *              revoked; anything else: reconnect with backoff and a new ticket.
 *
 * Dependency-free: the WebSocket, the ticket call and the timers are injected.
 */

import {
  MAILBOX_CLOSE_CODES,
  MAILBOX_PING_FRAME,
  type EphemeralEnvelope,
  type MailboxServerFrame,
  type ReceivedEnvelope,
} from "@saas/contracts/messaging";

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onopen: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onclose: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((event: any) => void) | null;
}

export type ConnectionState =
  /** Getting a ticket or opening. */
  | "connecting"
  /** `hello` received: live. */
  | "open"
  /** Lost; a reconnect is scheduled. */
  | "offline"
  /** Closed 4001: this device connected elsewhere. */
  | "replaced"
  /** Closed 4002, or the ticket route says the device is gone. */
  | "revoked"
  | "stopped";

export interface MailboxSocketDeps {
  createTicket(): Promise<{ ticket: string }>;
  /** `new WebSocket(url, protocols)`, with the URL already chosen. */
  openSocket(protocols: string[]): SocketLike;
  protocols(ticket: string): string[];
  onEnvelope(envelope: ReceivedEnvelope): Promise<void>;
  /** Ephemeral frame (e.g. typing indicator): never stored or acked. */
  onEphemeral?(envelope: EphemeralEnvelope): void;
  onState?(state: ConnectionState): void;
  /** Called once `hello` arrives: a good moment to send what waited. */
  onConnected?(): void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  random?: () => number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  ackDelayMs?: number;
}

const OPEN = 1;

export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
  return Math.round(base / 2 + (random() * base) / 2);
}

export class MailboxSocket {
  private socket: SocketLike | null = null;
  private current: ConnectionState = "stopped";
  private attempts = 0;
  private reconnectTimer: unknown = null;
  private pingTimer: unknown = null;
  private pongTimer: unknown = null;
  private ackTimer: unknown = null;
  private pendingAcks: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  /** Envelope ids handed to the handler on this connection: a repeat in flight is skipped. */
  private inFlight = new Set<string>();

  constructor(private readonly deps: MailboxSocketDeps) {}

  get state(): ConnectionState {
    return this.current;
  }

  private set(state: ConnectionState): void {
    if (this.current === state) return;
    this.current = state;
    this.deps.onState?.(state);
  }

  private timer(callback: () => void, ms: number): unknown {
    return (this.deps.setTimer ?? setTimeout)(callback, ms);
  }

  private clear(handle: unknown): void {
    if (handle !== null) (this.deps.clearTimer ?? clearTimeout)(handle as ReturnType<typeof setTimeout>);
  }

  start(): void {
    if (this.current !== "stopped" && this.current !== "replaced" && this.current !== "offline") return;
    this.attempts = 0;
    void this.connect();
  }

  /** Reconnect now (the browser came back online, or the member chose "Use here"). */
  reconnectNow(): void {
    if (this.current === "revoked" || this.current === "open" || this.current === "connecting") return;
    this.clear(this.reconnectTimer);
    this.reconnectTimer = null;
    this.attempts = 0;
    void this.connect();
  }

  private async connect(): Promise<void> {
    const run = ++this.generation;
    this.detach();
    this.set("connecting");
    let ticket: string;
    try {
      ticket = (await this.deps.createTicket()).ticket;
    } catch (error) {
      if (run !== this.generation) return;
      const status = (error as { status?: unknown })?.status;
      if (status === 404 || status === 403) return this.set("revoked");
      return this.scheduleReconnect();
    }
    if (run !== this.generation) return;

    let socket: SocketLike;
    try {
      socket = this.deps.openSocket(this.deps.protocols(ticket));
    } catch {
      return this.scheduleReconnect();
    }
    this.socket = socket;
    this.inFlight = new Set();
    socket.onmessage = (event) => {
      if (run === this.generation) this.onFrame(event.data);
    };
    socket.onclose = (event) => {
      if (run === this.generation) this.onClose(event.code);
    };
    socket.onerror = () => undefined;
  }

  private onFrame(data: unknown): void {
    if (typeof data !== "string") return;
    let frame: MailboxServerFrame;
    try {
      frame = JSON.parse(data) as MailboxServerFrame;
    } catch {
      return;
    }
    if (!frame || frame.v !== 1) return;
    switch (frame.type) {
      case "hello":
        this.attempts = 0;
        this.send(MAILBOX_PING_FRAME);
        this.set("open");
        this.schedulePing();
        this.deps.onConnected?.();
        return;
      case "pong":
        this.clear(this.pongTimer);
        this.pongTimer = null;
        return;
      case "envelope":
        return this.enqueue(frame.envelope);
      case "ephemeral":
        this.deps.onEphemeral?.(frame.envelope);
        return;
      case "error":
      default:
        return;
    }
  }

  private enqueue(envelope: ReceivedEnvelope): void {
    if (!envelope || typeof envelope.id !== "string" || this.inFlight.has(envelope.id)) return;
    this.inFlight.add(envelope.id);
    const generation = this.generation;
    this.queue = this.queue.then(async () => {
      try {
        await this.deps.onEnvelope(envelope);
      } catch {
        // Not stored: not acked. It comes again on the next connection.
        return;
      }
      if (generation === this.generation) this.ack(envelope.id);
    });
  }

  private ack(id: string): void {
    this.pendingAcks.push(id);
    if (this.pendingAcks.length >= 100) return this.flushAcks();
    if (this.ackTimer === null) this.ackTimer = this.timer(() => this.flushAcks(), this.deps.ackDelayMs ?? 30);
  }

  private flushAcks(): void {
    this.clear(this.ackTimer);
    this.ackTimer = null;
    const ids = this.pendingAcks.splice(0, this.pendingAcks.length);
    if (ids.length === 0) return;
    // A socket that closed meanwhile loses the ack: the envelopes come again and are skipped as seen.
    this.send(JSON.stringify({ v: 1, type: "ack", ids }));
  }

  private send(text: string): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(text);
    } catch {
      /* the close handler deals with it */
    }
  }

  private schedulePing(): void {
    this.clear(this.pingTimer);
    this.pingTimer = this.timer(() => {
      this.send(MAILBOX_PING_FRAME);
      this.clear(this.pongTimer);
      this.pongTimer = this.timer(() => {
        // No answer: the connection is dead even if the browser has not noticed.
        const socket = this.socket;
        this.generation++;
        this.detach();
        try {
          socket?.close(4000, "no pong");
        } catch {
          /* already gone */
        }
        this.scheduleReconnect();
      }, this.deps.pongTimeoutMs ?? 10_000);
      this.schedulePing();
    }, this.deps.pingIntervalMs ?? 25_000);
  }

  private onClose(code: number): void {
    this.flushAcks();
    this.detach();
    if (code === MAILBOX_CLOSE_CODES.REPLACED) return this.set("replaced");
    if (code === MAILBOX_CLOSE_CODES.REVOKED) return this.set("revoked");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.current === "stopped" && this.generation < 0) return;
    this.set("offline");
    this.clear(this.reconnectTimer);
    const delay = backoffMs(this.attempts++, this.deps.random);
    this.reconnectTimer = this.timer(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  /** Drop the current socket's handlers and timers (not the reconnect timer). */
  private detach(): void {
    this.clear(this.pingTimer);
    this.clear(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onopen = null;
    }
  }

  stop(): void {
    this.flushAcks();
    this.generation++;
    const socket = this.socket;
    this.detach();
    this.clear(this.reconnectTimer);
    this.reconnectTimer = null;
    try {
      socket?.close(1000, "closing");
    } catch {
      /* already gone */
    }
    this.set("stopped");
  }
}
