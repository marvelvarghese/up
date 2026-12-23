import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { authorize } from "@saas/policy-engine";
import type { AuthorizationRequest, MembershipFact } from "@saas/contracts/policy";
import type { RegisterDeviceRequest } from "@saas/contracts/messaging";
import { D1ApiAdapter } from "@saas/db/runner";
import { route } from "@messaging-worker/router";
import type { Env } from "@messaging-worker/env";
import { FakeSocket, MailboxRuntime, type FakeObject } from "./mailbox-runtime";

// The suite runs the Worker's real router against:
//   - a REAL SQLite engine (node:sqlite) migrated with the repo's migrations,
//     behind a D1-shaped binding. D1 is SQLite, so a statement that runs here
//     is a statement D1 runs;
//   - the REAL policy engine, behind a fetcher shaped like policy-worker;
//   - a small in-memory membership directory, behind a fetcher shaped like
//     membership-worker's authorization-context route;
//   - the REAL Mailbox class behind a `MAILBOX` namespace whose objects each
//     have a real SQLite database and are re-instantiated for every event
//     (./mailbox-runtime.ts).
// Nothing about the SQL, the routing, the validation or the policy decision
// is mocked.

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, "../../..");
const MIGRATIONS_ROOT = join(REPO_ROOT, "packages/db/src/migrations");

// ── Ids ─────────────────────────────────────────────────────

export const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const ORG_A_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
export const ORG_B_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";

export const ALICE = `usr_${"a11ce".padStart(32, "0")}`;
export const BOB = `usr_${"b0b".padStart(32, "0")}`;
export const CAROL = `usr_${"ca201".padStart(32, "0")}`;

// ── A D1 binding over a real SQLite database ────────────────

export interface TestDatabase {
  db: DatabaseSync;
  binding: D1Database;
  /** Count rows: `count("messaging_devices", "revoked_at IS NULL")`. */
  count(table: string, where?: string): number;
  close(): void;
}

export interface TestDatabaseOptions {
  /**
   * false: leave membership-worker's role assignments out of the database,
   * for a test that seeds them itself. By default the harness keeps them in
   * step with its directory.
   */
  membershipRows?: boolean;
  /**
   * Wait a random few milliseconds before every unit of work (a statement, or
   * a whole batch), so that requests running "at the same time" really do
   * interleave their statements in a different order on every run. Each unit
   * itself runs to completion once started, exactly as on D1, which executes
   * one statement (or one batch) at a time.
   */
  jitter?: boolean;
}

function migrationDirs(): string[] {
  return readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
}

export function createTestDatabase(options: TestDatabaseOptions = {}): TestDatabase {
  const db = new DatabaseSync(":memory:");
  // D1 enforces foreign keys; so does this.
  db.exec("PRAGMA foreign_keys = ON");
  for (const dir of migrationDirs()) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    // The runner's own splitter: the path a real migration takes to D1.
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }

  const pause = (): Promise<void> =>
    options.jitter
      ? new Promise((done) => setTimeout(done, Math.floor(Math.random() * 4)))
      : Promise.resolve();

  interface Prepared {
    bind(...values: unknown[]): Prepared;
    all<T>(): Promise<{ results: T[]; success: boolean }>;
    runSync(): { results: unknown[]; success: boolean };
  }

  function prepare(query: string): Prepared {
    let bound: unknown[] = [];
    const statement: Prepared = {
      bind(...values: unknown[]) {
        bound = values;
        return statement;
      },
      runSync() {
        const rows = db.prepare(query).all(...(bound as never[]));
        return { results: rows as unknown[], success: true };
      },
      async all<T>() {
        await pause();
        return statement.runSync() as { results: T[]; success: boolean };
      },
    };
    return statement;
  }

  const binding = {
    prepare,
    // D1's batch: one implicit transaction, all statements or none.
    async batch(statements: Prepared[]) {
      await pause();
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.runSync());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return {
    db,
    binding,
    count(table: string, where?: string): number {
      const sql = `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`;
      return (db.prepare(sql).get() as { n: number }).n;
    },
    close() {
      db.close();
    },
  };
}

// ── Membership and policy, as the Worker reaches them ───────

/** Who holds which organization role where. Remove an entry to remove a member. */
export class Directory {
  private readonly roles = new Map<string, Map<string, string>>();
  /**
   * Set by the harness: keeps membership-worker's own table in the test
   * database (the role assignments its answers come from) in step with this
   * directory, for the code that reads that table (the HD-8 sweep).
   */
  mirror: ((orgId: string, subjectId: string, role: string | null) => void) | null = null;

  add(orgId: string, subjectId: string, role = "builder"): this {
    if (!this.roles.has(orgId)) this.roles.set(orgId, new Map());
    this.roles.get(orgId)!.set(subjectId, role);
    this.mirror?.(orgId, subjectId, role);
    return this;
  }

  remove(orgId: string, subjectId: string): this {
    this.roles.get(orgId)?.delete(subjectId);
    this.mirror?.(orgId, subjectId, null);
    return this;
  }

  entries(): Array<[orgId: string, subjectId: string, role: string]> {
    return [...this.roles].flatMap(([orgId, members]) => [...members].map(([subjectId, role]) => [orgId, subjectId, role] as [string, string, string]));
  }

  facts(orgId: string, subjectId: string): MembershipFact[] {
    const role = this.roles.get(orgId)?.get(subjectId);
    if (!role) return [];
    return [{ kind: "role_assignment", role: role as MembershipFact["role"], scope: { kind: "organization", orgId } }];
  }
}

function fetcher(handle: (url: string, init: RequestInit) => Response | Promise<Response>): Fetcher {
  return {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return Promise.resolve(handle(url, init ?? {}));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

/** Every call the Worker made to membership-worker, by route, in order. */
export interface MembershipCalls {
  authorizationContext: string[];
  activeMembers: string[][];
}

/**
 * membership-worker's two internal routes the Worker uses:
 * `POST /v1/internal/membership/authorization-context` (one subject) and
 * `POST /v1/internal/membership/active-members` (a set, UP-9). Each call is
 * recorded in `calls`.
 */
export function membershipFetcher(
  directory: Directory,
  calls: MembershipCalls = { authorizationContext: [], activeMembers: [] },
): Fetcher {
  return fetcher((url, init) => {
    if (url.endsWith("/v1/internal/membership/authorization-context")) {
      const body = JSON.parse(String(init.body)) as { subject: { id: string }; orgId: string };
      calls.authorizationContext.push(body.subject.id);
      return Response.json({
        data: { memberships: directory.facts(body.orgId, body.subject.id) },
        meta: { requestId: "req_membership", cursor: null },
      });
    }
    if (url.endsWith("/v1/internal/membership/active-members")) {
      const body = JSON.parse(String(init.body)) as { orgId: string; subjectIds: string[] };
      calls.activeMembers.push(body.subjectIds);
      const members = body.subjectIds
        .map((subjectId) => ({ subjectId, memberships: directory.facts(body.orgId, subjectId) }))
        .filter((member) => member.memberships.length > 0);
      return Response.json({ data: { members }, meta: { requestId: "req_membership", cursor: null } });
    }
    return new Response("not found", { status: 404 });
  });
}

/** policy-worker's `POST /v1/internal/policy/authorize`, running the real engine. */
export function policyFetcher(): Fetcher {
  return fetcher((url, init) => {
    if (!url.endsWith("/v1/internal/policy/authorize")) return new Response("not found", { status: 404 });
    const request = JSON.parse(String(init.body)) as AuthorizationRequest;
    return Response.json({ data: authorize(request), meta: { requestId: "req_policy", cursor: null } });
  });
}

export function failingFetcher(): Fetcher {
  return fetcher(() => {
    throw new Error("network error");
  });
}

export interface Harness {
  env: Env;
  database: TestDatabase;
  directory: Directory;
  /** The Mailbox Durable Objects: one per device that has been addressed. */
  mailboxes: MailboxRuntime;
  /** Every call made to membership-worker. */
  membershipCalls: MembershipCalls;
  /** The Mailbox of a device in workspace A (or the workspace given). */
  mailbox(device: RegisteredDevice | string, orgId?: string): FakeObject;
  /** Call the Worker as `subjectId`, the way api-edge forwards a request. */
  call(
    method: string,
    path: string,
    subjectId: string | null,
    body?: unknown,
    subjectType?: string,
    extraHeaders?: Record<string, string>,
  ): Promise<Response>;
  close(): void;
}

/** Alice and Bob are members of workspace A; Carol is a member of workspace B only. */
export function createHarness(options: TestDatabaseOptions = {}): Harness {
  const database = createTestDatabase(options);
  const directory = new Directory()
    .add(ORG_A, ALICE, "owner")
    .add(ORG_A, BOB, "builder")
    .add(ORG_B, CAROL, "owner");
  // As membership-worker keeps it: a role assignment while someone is a
  // member, revoked when they are removed or leave.
  let assignment = 0;
  directory.mirror = (orgId, subjectId, role) => {
    database.db
      .prepare("UPDATE membership_role_assignments SET revoked_at = ? WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL")
      .run(new Date().toISOString(), orgId, subjectId);
    if (role) {
      database.db
        .prepare("INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role) VALUES (?, ?, ?, 'user', ?)")
        .run(`ra_${++assignment}`, orgId, subjectId, role);
    }
  };
  if (options.membershipRows === false) directory.mirror = null;
  for (const [orgId, subjectId, role] of directory.entries()) directory.mirror?.(orgId, subjectId, role);
  const mailboxes = new MailboxRuntime();
  const membershipCalls: MembershipCalls = { authorizationContext: [], activeMembers: [] };
  const env: Env = {
    PLATFORM_DB: database.binding,
    MEMBERSHIP_WORKER: membershipFetcher(directory, membershipCalls),
    POLICY_WORKER: policyFetcher(),
    MAILBOX: mailboxes.namespace,
    ENVIRONMENT: "test",
  };
  return {
    env,
    database,
    directory,
    mailboxes,
    membershipCalls,
    mailbox(device, orgId = ORG_A) {
      return mailboxes.object(`${orgId}/${typeof device === "string" ? device : device.uuid}`);
    },
    call(method, path, subjectId, body, subjectType = "user", extraHeaders) {
      return callWorker(env, method, path, subjectId, body, subjectType, extraHeaders);
    },
    close() {
      database.close();
      mailboxes.close();
    },
  };
}

export function callWorker(
  env: Env,
  method: string,
  path: string,
  subjectId: string | null,
  body?: unknown,
  subjectType = "user",
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { "x-request-id": "req_test", ...extraHeaders };
  if (subjectId) {
    headers["x-actor-subject-id"] = subjectId;
    headers["x-actor-subject-type"] = subjectType;
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return route(new Request(`https://messaging.internal${path}`, init), env);
}

export async function json<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

// ── Key material ────────────────────────────────────────────
// Bytes of the right length behind the right type byte. They are not real
// keys, and need not be: the server never does anything with a key but check
// its shape and hand it back.

function bytes(length: number, seed: number, typeByte?: number): string {
  const buf = Buffer.alloc(length);
  let x = (seed * 2654435761) >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = x >>> 24;
  }
  if (typeByte !== undefined) buf[0] = typeByte;
  return buf.toString("base64");
}

/** A 33-byte EC public key (0x05 + 32), distinct per seed. */
export const ecKey = (seed: number): string => bytes(33, seed, 0x05);
/** A 1569-byte Kyber1024 public key (0x08 + 1568), distinct per seed. */
export const kyberKey = (seed: number): string => bytes(1569, seed, 0x08);
/** A 64-byte signature, distinct per seed. */
export const signature = (seed: number): string => bytes(64, seed);
/** Base64 of `length` arbitrary bytes, optionally behind a type byte. */
export const rawBytes = bytes;

export interface RegistrationOptions {
  /** Which identity this device belongs to: same seed, same identity key. */
  identity?: number;
  name?: string;
  /** How many EC one-time keys, with ids from `firstKeyId`. */
  oneTime?: number;
  /** How many Kyber one-time keys, with ids from `firstKeyId`. */
  kyberOneTime?: number;
  firstKeyId?: number;
  replaceIdentity?: boolean;
}

export const SIGNED_PREKEY_ID = 7001;
export const LAST_RESORT_KEY_ID = 9001;

export function registration(options: RegistrationOptions = {}): RegisterDeviceRequest {
  const identity = options.identity ?? 1;
  const first = options.firstKeyId ?? 1;
  const oneTime = options.oneTime ?? 5;
  const kyberOneTime = options.kyberOneTime ?? 5;
  return {
    registrationId: 1234,
    identityKey: ecKey(identity),
    name: options.name ?? "Chrome on Mac",
    signedPreKey: { keyId: SIGNED_PREKEY_ID, publicKey: ecKey(identity + 100), signature: signature(identity + 100) },
    kyberLastResortPreKey: {
      keyId: LAST_RESORT_KEY_ID,
      publicKey: kyberKey(identity + 200),
      signature: signature(identity + 200),
    },
    oneTimePreKeys: Array.from({ length: oneTime }, (_, i) => ({ keyId: first + i, publicKey: ecKey(1000 + first + i) })),
    kyberOneTimePreKeys: Array.from({ length: kyberOneTime }, (_, i) => ({
      keyId: first + i,
      publicKey: kyberKey(5000 + first + i),
      signature: signature(5000 + first + i),
    })),
    ...(options.replaceIdentity !== undefined ? { replaceIdentity: options.replaceIdentity } : {}),
  };
}

export interface RegisteredDevice {
  id: string;
  uuid: string;
}

/** Register a device through the route and return its ids; fails the test if refused. */
export async function registerDevice(
  harness: Harness,
  subjectId: string,
  orgPublicId: string,
  options: RegistrationOptions = {},
): Promise<RegisteredDevice> {
  const response = await harness.call("POST", `/v1/organizations/${orgPublicId}/devices`, subjectId, registration(options));
  if (response.status !== 201) {
    throw new Error(`registerDevice: expected 201, got ${response.status}: ${await response.text()}`);
  }
  const body = await json<{ data: { device: { id: string } } }>(response);
  const id = body.data.device.id;
  const hex = id.slice(4);
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { id, uuid };
}

// ── Conversations, sends and sockets ────────────────────────

/** Base64 of a UTF-8 string: a stand-in for ciphertext the server cannot tell from the real thing. */
export const ciphertext = (text: string): string => Buffer.from(text, "utf8").toString("base64");

export async function openDirect(harness: Harness, me: string, other: string, org = ORG_A_PUBLIC): Promise<string> {
  const response = await harness.call("POST", `/v1/organizations/${org}/conversations`, me, {
    kind: "direct",
    userId: other,
  });
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(`openDirect: got ${response.status}: ${await response.text()}`);
  }
  return (await json<{ data: { conversation: { id: string } } }>(response)).data.conversation.id;
}

export async function createGroup(harness: Harness, me: string, others: string[], org = ORG_A_PUBLIC): Promise<string> {
  const response = await harness.call("POST", `/v1/organizations/${org}/conversations`, me, {
    kind: "group",
    userIds: others,
  });
  if (response.status !== 201) throw new Error(`createGroup: got ${response.status}: ${await response.text()}`);
  return (await json<{ data: { conversation: { id: string } } }>(response)).data.conversation.id;
}

export interface OutgoingTestEnvelope {
  to: RegisteredDevice;
  text: string;
  type?: number;
}

/** POST …/messages as `sender` from `from`, one envelope per entry. */
export function send(
  harness: Harness,
  sender: string,
  conversationId: string,
  from: RegisteredDevice,
  envelopes: OutgoingTestEnvelope[],
  options: { ephemeral?: boolean; ownDevicesOnly?: boolean; org?: string; idempotencyKey?: string } = {},
): Promise<Response> {
  return harness.call(
    "POST",
    `/v1/organizations/${options.org ?? ORG_A_PUBLIC}/conversations/${conversationId}/messages`,
    sender,
    {
      senderDeviceId: from.id,
      envelopes: envelopes.map((e) => ({ deviceId: e.to.id, type: e.type ?? 1, ciphertext: ciphertext(e.text) })),
      ...(options.ephemeral !== undefined ? { ephemeral: options.ephemeral } : {}),
      ...(options.ownDevicesOnly !== undefined ? { ownDevicesOnly: options.ownDevicesOnly } : {}),
    },
    "user",
    options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {},
  );
}

/** Ask for a socket ticket as `owner`; returns the response and the ticket when there is one. */
export async function mintTicket(
  harness: Harness,
  owner: string,
  device: RegisteredDevice,
  org = ORG_A_PUBLIC,
): Promise<{ response: Response; ticket: string | null; expiresAt: string | null }> {
  const response = await harness.call("POST", `/v1/organizations/${org}/devices/${device.id}/socket-tickets`, owner);
  if (response.status !== 201) return { response, ticket: null, expiresAt: null };
  const body = await json<{ data: { ticket: string; expiresAt: string } }>(response.clone());
  return { response, ticket: body.data.ticket, expiresAt: body.data.expiresAt };
}

export interface OpenedSocket {
  response: Response;
  /** The device's end of the socket, or null when the upgrade was refused. */
  socket: FakeSocket | null;
}

/** The WebSocket upgrade, as api-edge forwards it: no actor, the ticket as a subprotocol. */
export async function upgrade(
  harness: Harness,
  device: RegisteredDevice | string,
  protocols: string | null,
  org = ORG_A_PUBLIC,
): Promise<OpenedSocket> {
  const headers: Record<string, string> = { "x-request-id": "req_test", upgrade: "websocket" };
  if (protocols !== null) headers["sec-websocket-protocol"] = protocols;
  const id = typeof device === "string" ? device : device.id;
  const response = await route(
    new Request(`https://messaging.internal/v1/organizations/${org}/devices/${id}/socket`, { method: "GET", headers }),
    harness.env,
  );
  const socket = response.status === 101 ? (response as unknown as { webSocket: FakeSocket }).webSocket : null;
  return { response, socket };
}

/** Mint a ticket as `owner` and open the device's socket with it; fails the test if either is refused. */
export async function connect(
  harness: Harness,
  owner: string,
  device: RegisteredDevice,
  org = ORG_A_PUBLIC,
): Promise<FakeSocket> {
  const { ticket, response } = await mintTicket(harness, owner, device, org);
  if (!ticket) throw new Error(`connect: no ticket, got ${response.status}`);
  const opened = await upgrade(harness, device, `up.v1, up.ticket.${ticket}`, org);
  if (!opened.socket) throw new Error(`connect: upgrade refused with ${opened.response.status}`);
  return opened.socket;
}

/** Let deferred runtime work (a device's Close answer) run. */
export const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
