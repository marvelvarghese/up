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

// The suite runs the Worker's real router against:
//   - a REAL SQLite engine (node:sqlite) migrated with the repo's migrations,
//     behind a D1-shaped binding. D1 is SQLite, so a statement that runs here
//     is a statement D1 runs;
//   - the REAL policy engine, behind a fetcher shaped like policy-worker;
//   - a small in-memory membership directory, behind a fetcher shaped like
//     membership-worker's authorization-context route.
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

  add(orgId: string, subjectId: string, role = "builder"): this {
    if (!this.roles.has(orgId)) this.roles.set(orgId, new Map());
    this.roles.get(orgId)!.set(subjectId, role);
    return this;
  }

  remove(orgId: string, subjectId: string): this {
    this.roles.get(orgId)?.delete(subjectId);
    return this;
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

/** membership-worker's `POST /v1/internal/membership/authorization-context`. */
export function membershipFetcher(directory: Directory): Fetcher {
  return fetcher((url, init) => {
    if (!url.endsWith("/v1/internal/membership/authorization-context")) {
      return new Response("not found", { status: 404 });
    }
    const body = JSON.parse(String(init.body)) as { subject: { id: string }; orgId: string };
    return Response.json({
      data: { memberships: directory.facts(body.orgId, body.subject.id) },
      meta: { requestId: "req_membership", cursor: null },
    });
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
  /** Call the Worker as `subjectId`, the way api-edge forwards a request. */
  call(method: string, path: string, subjectId: string | null, body?: unknown, subjectType?: string): Promise<Response>;
  close(): void;
}

/** Alice and Bob are members of workspace A; Carol is a member of workspace B only. */
export function createHarness(options: TestDatabaseOptions = {}): Harness {
  const database = createTestDatabase(options);
  const directory = new Directory()
    .add(ORG_A, ALICE, "owner")
    .add(ORG_A, BOB, "builder")
    .add(ORG_B, CAROL, "owner");
  const env: Env = {
    PLATFORM_DB: database.binding,
    MEMBERSHIP_WORKER: membershipFetcher(directory),
    POLICY_WORKER: policyFetcher(),
    ENVIRONMENT: "test",
  };
  return {
    env,
    database,
    directory,
    call(method, path, subjectId, body, subjectType = "user") {
      return callWorker(env, method, path, subjectId, body, subjectType);
    },
    close() {
      database.close();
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
): Promise<Response> {
  const headers: Record<string, string> = { "x-request-id": "req_test" };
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
