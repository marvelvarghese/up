import { DatabaseSync } from "node:sqlite";
import { Mailbox } from "@messaging-worker/mailbox";

// A stand-in for the parts of the Durable Object runtime the Mailbox uses,
// faithful where it matters:
//
//   - STORAGE IS A REAL SQLITE DATABASE (node:sqlite), one per object, behind
//     the `ctx.storage.sql.exec` shape. A statement that runs here is a
//     statement the object's SQLite runs. BLOBs come back as ArrayBuffers, as
//     they do in workerd.
//   - EVERY EVENT GETS A NEW Mailbox INSTANCE over the same storage and the
//     same accepted sockets. That is hibernation taken to its limit: the
//     runtime may evict the object between any two events, so anything the
//     class kept in a field would be lost here on the very next call. A
//     mailbox that passes these tests holds no state in memory.
//   - SOCKETS follow the WebSocket Hibernation API: `acceptWebSocket` hands
//     the server end to the runtime, which calls `webSocketMessage` and
//     `webSocketClose` on the object, answers the configured auto-response
//     without waking it, and keeps a closed socket in `getWebSockets()` until
//     the peer's Close has been processed (so code that sends to "every
//     socket" must cope with a closed one, as it must in production).
//   - ALARMS are a timestamp the test fires by hand.
//
// What it does not model: input and output gates (the Mailbox's SQL is
// synchronous, and each event here runs to completion before the next), and
// the network. The real thing was also run under workerd; see
// specs/epics/up-messenger/IMPLEMENTATION-STATUS.md.

const OPEN = 1;
const CLOSED = 3;

export interface CloseEvent {
  code: number;
  reason: string;
}

/** One end of a WebSocket pair. */
export class FakeSocket {
  readyState = OPEN;
  peer!: FakeSocket;
  /** Text frames that arrived at THIS end, in order. */
  readonly received: string[] = [];
  /** Set when the other end closed the socket. */
  closedByPeer: CloseEvent | null = null;
  /** Set on a server end once the object accepted it. */
  object: FakeObject | null = null;
  private attachment: unknown = null;

  send(data: string): void {
    if (this.readyState !== OPEN) throw new TypeError("WebSocket is not open");
    this.peer.arrive(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState !== OPEN) throw new TypeError("WebSocket is already closed");
    this.readyState = CLOSED;
    this.peer.peerClosed({ code, reason });
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }

  /** The frames this end received, parsed. */
  frames<T = Record<string, unknown>>(): T[] {
    return this.received.map((text) => JSON.parse(text) as T);
  }

  private arrive(data: string): void {
    if (this.readyState !== OPEN) return;
    const object = this.object;
    if (!object) {
      this.received.push(data);
      return;
    }
    // A server end the object accepted: the runtime answers a configured
    // ping itself, and wakes the object for anything else.
    const auto = object.state.autoResponse;
    if (auto && data === auto.request) {
      this.send(auto.response);
      return;
    }
    object.instance().webSocketMessage(this as unknown as WebSocket, data);
  }

  private peerClosed(event: CloseEvent): void {
    const wasOpen = this.readyState === OPEN;
    this.closedByPeer = event;
    const object = this.object;
    if (object) {
      // The device's Close frame reached the object (its own, or its answer
      // to ours). The handler runs, and only then is the socket forgotten.
      object.instance().webSocketClose(this as unknown as WebSocket, event.code, event.reason);
      this.readyState = CLOSED;
      object.state.forget(this);
      return;
    }
    // A device's end: it answers a server Close with its own, a moment
    // later. Until that answer is processed the server end is closed but
    // still listed by getWebSockets().
    if (wasOpen) {
      this.readyState = CLOSED;
      queueMicrotask(() => this.peer.peerClosed(event));
    }
  }
}

class FakeWebSocketPair {
  0: FakeSocket;
  1: FakeSocket;
  constructor() {
    this[0] = new FakeSocket();
    this[1] = new FakeSocket();
    this[0].peer = this[1];
    this[1].peer = this[0];
  }
}

class FakeRequestResponsePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

/** workerd's Response accepts a 101 carrying a socket; Node's refuses the status. */
class UpgradeAwareResponse extends Response {
  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
    if (init?.status === 101) {
      const { webSocket, ...rest } = init;
      super(null, { ...rest, status: 200 });
      Object.defineProperty(this, "status", { value: 101 });
      Object.defineProperty(this, "webSocket", { value: webSocket ?? null });
      return;
    }
    super(body, init);
  }
}

let installed = false;

/** Put the Workers globals the Mailbox uses into this test context. Idempotent. */
export function installWorkersGlobals(): void {
  if (installed) return;
  installed = true;
  const scope = globalThis as Record<string, unknown>;
  scope.WebSocketPair = FakeWebSocketPair;
  scope.WebSocketRequestResponsePair = FakeRequestResponsePair;
  scope.Response = UpgradeAwareResponse;
}

type SqlValue = string | number | null | ArrayBuffer;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

class FakeSqlStorage {
  constructor(private readonly db: DatabaseSync) {}

  exec<T extends Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]) {
    const params = bindings.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value));
    const raw = this.db.prepare(query).all(...(params as never[])) as Array<Record<string, unknown>>;
    const rows = raw.map((row) => {
      const out: Record<string, SqlValue> = {};
      for (const [column, value] of Object.entries(row)) {
        out[column] = value instanceof Uint8Array ? toArrayBuffer(value) : (value as SqlValue);
      }
      return out as T;
    });
    return {
      toArray: (): T[] => rows,
      one: (): T => {
        if (rows.length !== 1) throw new Error(`Expected exactly one row, got ${rows.length}`);
        return rows[0]!;
      },
      [Symbol.iterator]: () => rows[Symbol.iterator](),
    };
  }
}

export class FakeState {
  readonly storage: {
    sql: FakeSqlStorage;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
  /** Epoch milliseconds the alarm is set for, or null. */
  alarmAt: number | null = null;
  autoResponse: FakeRequestResponsePair | null = null;
  private sockets: FakeSocket[] = [];

  constructor(db: DatabaseSync, private readonly owner: FakeObject) {
    this.storage = {
      sql: new FakeSqlStorage(db),
      getAlarm: () => Promise.resolve(this.alarmAt),
      setAlarm: (at: number) => {
        this.alarmAt = at;
        return Promise.resolve();
      },
      deleteAlarm: () => {
        this.alarmAt = null;
        return Promise.resolve();
      },
    };
  }

  acceptWebSocket(socket: FakeSocket): void {
    socket.object = this.owner;
    this.sockets.push(socket);
  }

  getWebSockets(): FakeSocket[] {
    return [...this.sockets];
  }

  setWebSocketAutoResponse(pair?: FakeRequestResponsePair): void {
    this.autoResponse = pair ?? null;
  }

  forget(socket: FakeSocket): void {
    this.sockets = this.sockets.filter((s) => s !== socket);
  }
}

/** One Durable Object: its storage, its sockets, and a fresh class instance per event. */
export class FakeObject {
  readonly db = new DatabaseSync(":memory:");
  readonly state: FakeState = new FakeState(this.db, this);
  /** How many times the class was constructed: once per event. */
  constructions = 0;

  instance(): Mailbox {
    this.constructions += 1;
    return new Mailbox(this.state as unknown as DurableObjectState, {});
  }

  /** Fire the alarm as the runtime would, clearing it first. */
  async fireAlarm(): Promise<void> {
    this.state.alarmAt = null;
    await this.instance().alarm();
  }

  /** Every row of every table in this object's database. */
  dump(): Record<string, Array<Record<string, unknown>>> {
    const tables = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    const out: Record<string, Array<Record<string, unknown>>> = {};
    for (const { name } of tables) {
      out[name] = this.db.prepare(`SELECT * FROM ${name}`).all() as Array<Record<string, unknown>>;
    }
    return out;
  }

  /** Rows in a table; 0 for an object nothing has addressed yet (its storage is empty). */
  count(table: string, where?: string): number {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) return 0;
    const sql = `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`;
    return (this.db.prepare(sql).get() as { n: number }).n;
  }
}

export interface MailboxCall {
  name: string;
  path: string;
  method: string;
}

/** The `MAILBOX` namespace: `idFromName` → `get` → `fetch`, one FakeObject per name. */
export class MailboxRuntime {
  private readonly objects = new Map<string, FakeObject>();
  /** Every call any stub received, in order. */
  readonly calls: MailboxCall[] = [];
  /**
   * Runs before each call reaches its object. Throw to make the object
   * unreachable; do anything else (revoke a device, say) to make the world
   * move between a send's validation and its delivery.
   */
  intercept: ((call: MailboxCall) => void | Promise<void>) | null = null;

  constructor() {
    installWorkersGlobals();
  }

  readonly namespace = {
    idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
    get: (id: DurableObjectId) => {
      const name = (id as unknown as { name: string }).name;
      return {
        fetch: async (input: string | Request, init?: RequestInit): Promise<Response> => {
          const request = typeof input === "string" ? new Request(input, init) : input;
          const call = { name, path: new URL(request.url).pathname, method: request.method };
          this.calls.push(call);
          if (this.intercept) await this.intercept(call);
          return this.object(name).instance().fetch(request);
        },
      } as unknown as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;

  /** The object with this name, created empty on first use (as the runtime does). */
  object(name: string): FakeObject {
    let object = this.objects.get(name);
    if (!object) {
      object = new FakeObject();
      this.objects.set(name, object);
    }
    return object;
  }

  /** Objects that have been addressed at least once. */
  all(): Map<string, FakeObject> {
    return this.objects;
  }

  close(): void {
    for (const object of this.objects.values()) object.db.close();
  }
}
