import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { authorize } from "@saas/policy-engine";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import type { EnqueueNotificationRequest } from "@saas/contracts/notifications";
import { INTERNAL_USERS_BATCH_PATH } from "@saas/contracts/people";
import { D1ApiAdapter } from "@saas/db/runner";
import edge from "@api-edge/index";
import type { Env as EdgeEnv } from "@api-edge/env";
import { route as identityRoute } from "@identity-worker/router";
import type { Env as IdentityEnv } from "@identity-worker/env";
import { route as membershipRoute } from "@membership-worker/router";
import type { Env as MembershipEnv } from "@membership-worker/env";
import { route as billingRoute } from "@billing-worker/router";
import type { Env as BillingEnv } from "@billing-worker/env";

// The whole road a request travels, with nothing on it mocked:
//
//   api-edge (the real Worker entry: routing, session resolution, the actor
//     headers it sets, rate-limit families)
//     → identity-worker   (the real router: sign-in by emailed code, sessions,
//                          profiles, the internal batch lookup)
//     → membership-worker (the real router: workspaces, invitations, the
//                          directory, leaving)
//         → policy        (the real engine, behind policy-worker's route)
//         → billing-worker (the real router: the free plan and its limits)
//         → identity-worker (the batch lookup, over a counted binding)
//
// all on ONE real SQLite database (node:sqlite) migrated with the repo's
// migrations, behind a D1-shaped binding. D1 is SQLite, so a statement that
// runs here is a statement D1 runs. Only the email provider is absent: the
// notification a Worker would enqueue is captured instead of sent.

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, "../../..");
const MIGRATIONS_ROOT = join(REPO_ROOT, "packages/db/src/migrations");

// ── A D1 binding over a real SQLite database ────────────────

export interface TestDatabase {
  db: DatabaseSync;
  binding: D1Database;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  run(sql: string, ...params: unknown[]): void;
  close(): void;
}

export function createTestDatabase(): TestDatabase {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dirs = readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
  for (const dir of dirs) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    // The runner's own splitter: the path a real migration takes to D1.
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }

  interface Prepared {
    bind(...values: unknown[]): Prepared;
    all<T>(): Promise<{ results: T[]; success: boolean }>;
    runSync(): { results: unknown[]; success: boolean };
  }

  function prepare(query: string): Prepared {
    let bound: unknown[] = [];
    const statement: Prepared = {
      bind(...values: unknown[]) {
        // D1 refuses a statement with more than 100 bound parameters. So does
        // this, so that a query which would only fail in production fails here.
        if (values.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${values.length})`);
        bound = values;
        return statement;
      },
      runSync() {
        const rows = db.prepare(query).all(...(bound as never[]));
        return { results: rows as unknown[], success: true };
      },
      async all<T>() {
        // Yield first: requests "at the same time" then interleave statement
        // by statement, as they do on D1, which runs one statement at a time.
        await Promise.resolve();
        return statement.runSync() as { results: T[]; success: boolean };
      },
    };
    return statement;
  }

  const binding = {
    prepare,
    // D1's batch: one implicit transaction, all statements or none.
    async batch(statements: Prepared[]) {
      await Promise.resolve();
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
    all<T>(sql: string, ...params: unknown[]): T[] {
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
    run(sql: string, ...params: unknown[]): void {
      db.prepare(sql).run(...(params as never[]));
    },
    close() {
      db.close();
    },
  };
}

// ── Service bindings ────────────────────────────────────────

type Handler = (request: Request) => Response | Promise<Response>;

function binding(handle: Handler): Fetcher {
  return {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      // The edge forwards a request body as a stream; Node wants to be told.
      const request =
        input instanceof Request
          ? input
          : new Request(input.toString(), { ...init, ...(init?.body ? { duplex: "half" } : {}) } as RequestInit);
      return Promise.resolve(handle(request));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

/** policy-worker's `POST /v1/internal/policy/authorize`, running the real engine. */
function policyBinding(): Fetcher {
  return binding(async (request) => {
    if (!request.url.endsWith("/v1/internal/policy/authorize")) return new Response("not found", { status: 404 });
    const body = (await request.json()) as AuthorizationRequest;
    return Response.json({ data: authorize(body), meta: { requestId: "req_policy", cursor: null } });
  });
}

// ── Ids ─────────────────────────────────────────────────────

export function uuidOf(publicId: string): string {
  const hex = publicId.slice(publicId.indexOf("_") + 1);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function publicIdOf(prefix: string, uuid: string): string {
  return `${prefix}_${uuid.replace(/-/g, "")}`;
}

// ── The stack ───────────────────────────────────────────────

export interface Person {
  token: string;
  userId: string;
  email: string;
}

export interface StackOptions {
  /** membership-worker's DEBUG_DELIVERY: "true" answers an invitation with its token (stage), "false" emails it (prod). Default "false". */
  debugDelivery?: "true" | "false";
  /** membership-worker's CONSOLE_ORIGIN. Default the stage console. */
  consoleOrigin?: string | null;
}

export const CONSOLE_ORIGIN = "https://up-web-console-next-stage.cookpool.workers.dev";

export interface Stack {
  database: TestDatabase;
  /** Every call membership-worker made to identity-worker, in order. */
  identityLookups: { path: string; userIds: string[] }[];
  /** Every notification a Worker asked to be sent, in order. Nothing is sent. */
  notifications: EnqueueNotificationRequest[];
  membershipEnv: MembershipEnv;
  identityEnv: IdentityEnv;
  /** Every path identity-worker asked membership-worker for, in order (UP-9). */
  membershipLookups: string[];
  /** A request to the public API, as a browser makes it. */
  api(method: string, path: string, token?: string | null, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  /** Sign in by emailed code, through the edge. Creates the account on first use. */
  signIn(email: string, displayName?: string): Promise<Person>;
  /** Create a workspace as `owner` and return its public id. */
  createWorkspace(owner: Person, name: string): Promise<string>;
  /** Invite `email` as `role`; returns the invitation's public id and its token (from the email, or the debug response). */
  invite(admin: Person, orgId: string, email: string, role?: string): Promise<{ id: string; token: string | null; response: Response }>;
  /** Invite, sign the person in, accept by id: a member in one line. */
  addMember(admin: Person, orgId: string, email: string, role?: string, displayName?: string): Promise<Person>;
  close(): void;
}

export async function json<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export function createStack(options: StackOptions = {}): Stack {
  const database = createTestDatabase();
  const identityLookups: Stack["identityLookups"] = [];
  const notifications: EnqueueNotificationRequest[] = [];

  const policy = policyBinding();

  // Captures what would be emailed and answers as notifications-worker does.
  const notificationsBinding = binding(async (request) => {
    const body = (await request.json()) as EnqueueNotificationRequest;
    notifications.push(body);
    return Response.json(
      { data: { notification: { id: `ntf_${notifications.length}` } }, meta: { requestId: "req_ntf", cursor: null } },
      { status: 201 },
    );
  });

  const identityEnv: IdentityEnv = {
    PLATFORM_DB: database.binding,
    POLICY_WORKER: policy,
    NOTIFICATIONS_WORKER: notificationsBinding,
    ENVIRONMENT: "test",
    // The sign-in code comes back in the response, as on stage.
    DEBUG_DELIVERY: "true",
    SOLO_MODE: "false",
  };
  const identity = binding((request) => identityRoute(request, identityEnv));

  const billingEnv: BillingEnv = { PLATFORM_DB: database.binding, POLICY_WORKER: policy, ENVIRONMENT: "test" };
  const billing = binding((request) => billingRoute(request, billingEnv));

  const membershipEnv: MembershipEnv = {
    PLATFORM_DB: database.binding,
    POLICY_WORKER: policy,
    BILLING_WORKER: billing,
    NOTIFICATIONS_WORKER: notificationsBinding,
    // The same identity-worker, behind a binding that records each call.
    IDENTITY_WORKER: binding(async (request) => {
      const url = new URL(request.url);
      let userIds: string[] = [];
      if (url.pathname === INTERNAL_USERS_BATCH_PATH) {
        userIds = ((await request.clone().json()) as { userIds: string[] }).userIds;
      }
      identityLookups.push({ path: url.pathname, userIds });
      return identityRoute(request, identityEnv);
    }),
    ENVIRONMENT: "test",
    DEBUG_DELIVERY: options.debugDelivery ?? "false",
    SOLO_MODE: "false",
    ...(options.consoleOrigin === null ? {} : { CONSOLE_ORIGIN: options.consoleOrigin ?? CONSOLE_ORIGIN }),
  };
  const membership = binding((request) => membershipRoute(request, membershipEnv));
  const membershipLookups: string[] = [];
  // identity-worker's calls to membership-worker are recorded (the photo route, UP7).
  identityEnv.MEMBERSHIP_WORKER = binding((request) => {
    membershipLookups.push(new URL(request.url).pathname);
    return membershipRoute(request, membershipEnv);
  });
  billingEnv.MEMBERSHIP_WORKER = membership;

  const edgeEnv: EdgeEnv = {
    ENVIRONMENT: "test",
    SOLO_MODE: "false",
    IDENTITY_WORKER: identity,
    MEMBERSHIP_WORKER: membership,
    BILLING_WORKER: billing,
  };

  async function api(
    method: string,
    path: string,
    token?: string | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const all: Record<string, string> = { ...headers };
    if (token) all.authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers: all };
    if (body instanceof Uint8Array) {
      // A raw body (a profile photo); the caller sets its content-type.
      init.body = body;
    } else if (body !== undefined) {
      all["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return edge.fetch(new Request(`https://api.up.test${path}`, init), edgeEnv);
  }

  async function signIn(email: string, displayName?: string): Promise<Person> {
    const started = await api("POST", "/v1/auth/login/start", null, { email });
    if (started.status !== 200) throw new Error(`login/start: ${started.status} ${await started.text()}`);
    const start = await json<{ data: { challengeId: string; delivery: { code: string } } }>(started);
    const completed = await api("POST", "/v1/auth/login/complete", null, {
      challengeId: start.data.challengeId,
      code: start.data.delivery.code,
    });
    if (completed.status !== 200) throw new Error(`login/complete: ${completed.status} ${await completed.text()}`);
    const done = await json<{ data: { token: string; user: { id: string; email: string } } }>(completed);
    const person = { token: done.data.token, userId: done.data.user.id, email: done.data.user.email };
    if (displayName !== undefined) {
      const patched = await api("PATCH", "/v1/auth/profile", person.token, { displayName });
      if (patched.status !== 200) throw new Error(`profile: ${patched.status} ${await patched.text()}`);
    }
    return person;
  }

  async function createWorkspace(owner: Person, name: string): Promise<string> {
    const response = await api("POST", "/v1/organizations", owner.token, { name });
    if (response.status !== 201) throw new Error(`createWorkspace: ${response.status} ${await response.text()}`);
    return (await json<{ data: { organization: { id: string } } }>(response)).data.organization.id;
  }

  async function invite(admin: Person, orgId: string, email: string, role = "viewer") {
    const before = notifications.length;
    const response = await api("POST", `/v1/organizations/${orgId}/invitations`, admin.token, { email, role });
    if (response.status !== 201) return { id: "", token: null, response };
    const body = await json<{ data: { invitation: { id: string }; delivery?: { token: string } } }>(response.clone());
    let token: string | null = body.data.delivery?.token ?? null;
    const mail = notifications.slice(before).find((n) => n.templateKey === "invitation.created");
    const link = mail?.ephemeralTemplateData?.joinUrl;
    if (typeof link === "string") token = new URLSearchParams(link.slice(link.indexOf("#") + 1)).get("token");
    return { id: body.data.invitation.id, token, response };
  }

  async function addMember(admin: Person, orgId: string, email: string, role = "viewer", displayName?: string) {
    const invitation = await invite(admin, orgId, email, role);
    if (!invitation.id) throw new Error(`invite: ${invitation.response.status} ${await invitation.response.text()}`);
    const person = await signIn(email, displayName);
    const accepted = await api("POST", `/v1/invitations/${invitation.id}/accept`, person.token);
    if (accepted.status !== 200) throw new Error(`accept: ${accepted.status} ${await accepted.text()}`);
    return person;
  }

  return {
    database,
    identityLookups,
    notifications,
    membershipEnv,
    identityEnv,
    membershipLookups,
    api,
    signIn,
    createWorkspace,
    invite,
    addMember,
    close() {
      database.close();
    },
  };
}

/**
 * Call membership-worker directly, the way api-edge forwards a request: with
 * the actor headers already set. For the cases the edge cannot produce (an
 * API key as the actor, a request that never passed the edge).
 */
export function callMembership(
  env: MembershipEnv,
  method: string,
  path: string,
  actor: { id: string; type?: string; email?: string } | null,
  body?: unknown,
  host = "https://membership.internal",
): Promise<Response> {
  const headers: Record<string, string> = { "x-request-id": "req_test" };
  if (actor) {
    headers["x-actor-subject-id"] = actor.id;
    headers["x-actor-subject-type"] = actor.type ?? "user";
    if (actor.email !== undefined) headers["x-actor-email"] = actor.email;
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return membershipRoute(new Request(`${host}${path}`, init), env);
}
