import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "@api-edge/index";
import { isSoloMode, isSoloSuppressed } from "@api-edge/solo-mode";

const TEMPLATE_DIR = dirname(fileURLToPath(import.meta.url));

// ── Fake service bindings (mirrors the other facade tests) ──────────────

function ok200(body: unknown = { data: {}, meta: { requestId: "req_inner", cursor: null } }): Fetcher {
  return {
    fetch(): Promise<Response> {
      return Promise.resolve(Response.json(body));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

// IDENTITY_WORKER stub that resolves any bearer token to a user actor, so the
// baseline (SOLO_MODE off) pass-through paths reach their downstream worker.
function sessionFetcher(userId = "usr_abc123"): Fetcher {
  return {
    fetch(input: string | Request | URL): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v1/auth/resolve")) {
        return Promise.resolve(
          Response.json({
            data: {
              actor: { actorType: "user", actorId: userId, email: "user@test.com" },
              session: { id: "ses_abc" },
              user: { id: userId, email: "user@test.com", displayName: "Test" },
            },
            meta: { requestId: "req_inner", cursor: null },
          }),
        );
      }
      return Promise.resolve(Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } }));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

function makeEnv(soloMode: boolean) {
  return {
    ENVIRONMENT: "test",
    ...(soloMode ? { SOLO_MODE: "true" } : {}),
    IDENTITY_WORKER: sessionFetcher(),
    MEMBERSHIP_WORKER: ok200(),
    PROJECTS_WORKER: ok200(),
    EVENTS_WORKER: ok200(),
    CONFIG_WORKER: ok200(),
    WEBHOOKS_WORKER: ok200(),
    METERING_WORKER: ok200(),
    BILLING_WORKER: ok200(),
    NOTIFICATIONS_WORKER: ok200(),
    INTEGRATIONS_WORKER: ok200(),
  };
}

function req(path: string, method = "GET"): Request {
  return new Request(`https://api.test${path}`, {
    method,
    headers: { authorization: "Bearer tok_test", "x-request-id": "req_test" },
  });
}

// ── Pure predicate: isSoloMode ──────────────────────────────────────────

describe("isSoloMode", () => {
  it('is true only for the exact string "true"', () => {
    expect(isSoloMode({ SOLO_MODE: "true" } as never)).toBe(true);
    expect(isSoloMode({} as never)).toBe(false);
    expect(isSoloMode({ SOLO_MODE: "false" } as never)).toBe(false);
    expect(isSoloMode({ SOLO_MODE: "1" } as never)).toBe(false);
    expect(isSoloMode({ SOLO_MODE: "TRUE" } as never)).toBe(false);
  });
});

// ── Pure predicate: isSoloSuppressed (the suppression policy) ────────────

describe("isSoloSuppressed — suppressed surfaces", () => {
  const suppressed: Array<[string, string]> = [
    ["/v1/organizations/org_x/members", "GET"],
    ["/v1/organizations/org_x/members/mbr_y", "DELETE"],
    ["/v1/organizations/org_x/invitations", "POST"],
    ["/v1/organizations/org_x/invitations/inv_y", "DELETE"],
    ["/v1/organizations/org_x/invitations/accept", "POST"],
    ["/v1/organizations/org_x/api-keys", "POST"],
    ["/v1/organizations/org_x/api-keys/key_y", "DELETE"],
    ["/v1/organizations/org_x/projects", "GET"],
    ["/v1/organizations/org_x/projects/prj_y", "GET"],
    ["/v1/organizations/org_x/projects/prj_y/environments", "GET"],
    ["/v1/organizations/org_x/usage", "GET"],
    ["/v1/organizations/org_x/usage/summary", "GET"],
    ["/v1/organizations/org_x/quotas/check", "POST"],
    ["/v1/organizations/org_x/webhooks/ep_y", "GET"],
    ["/v1/organizations/org_x/integrations", "GET"],
    ["/v1/organizations/org_x/integrations/github", "GET"],
    ["/ingress/github/webhook", "POST"],
  ];
  it.each(suppressed)("suppresses %s %s", (path, method) => {
    expect(isSoloSuppressed(path, method)).toBe(true);
  });
});

describe("isSoloSuppressed — kept (single-user) surfaces", () => {
  const kept: Array<[string, string]> = [
    ["/v1/organizations", "GET"], // list (resolve the personal org)
    ["/v1/organizations/org_x", "GET"], // read the personal org
    // Bootstrapping the personal org. The one-org rule is enforced in
    // membership-worker (which can count the account's orgs); suppressing the
    // verb here also blocked the FIRST org, stranding any account whose
    // login-time auto-provisioning didn't land.
    ["/v1/organizations", "POST"],
    ["/v1/auth/session", "GET"],
    ["/v1/auth/login/start", "POST"],
    ["/v1/auth/profile", "PATCH"],
    ["/v1/organizations/org_x/billing/checkout", "POST"],
    ["/v1/organizations/org_x/billing/portal", "POST"],
    ["/v1/billing/webhooks/polar", "POST"], // provider webhook ≠ outbound webhooks
    ["/v1/organizations/org_x/config/feature-flags", "GET"],
    ["/v1/organizations/org_x/config/settings", "GET"],
    ["/v1/organizations/org_x/audit", "GET"], // silent audit kept
    ["/v1/notifications/preferences", "GET"],
    ["/health", "GET"],
  ];
  it.each(kept)("keeps %s %s", (path, method) => {
    expect(isSoloSuppressed(path, method)).toBe(false);
  });
});

// ── Integration: the switch through the worker entrypoint ───────────────

describe("worker.fetch with SOLO_MODE on", () => {
  const env = makeEnv(true);

  it.each([
    "/v1/organizations/org_x/members",
    "/v1/organizations/org_x/projects",
    "/v1/organizations/org_x/usage",
    "/v1/organizations/org_x/integrations",
    "/v1/organizations/org_x/webhooks/ep_1",
  ])("404s suppressed route %s", async (path) => {
    const res = await worker.fetch(req(path), env as never);
    expect(res.status).toBe(404);
  });

  it("keeps org bootstrap reachable (POST /v1/organizations)", async () => {
    // The Solo one-org rule is membership-worker's call — the edge must let the
    // account's FIRST org through, or an account whose login-time provisioning
    // no-oped can never obtain one (the console's onboarding fallback 404s).
    const res = await worker.fetch(req("/v1/organizations", "POST"), env as never);
    expect(res.status).not.toBe(404);
  });

  it("keeps the personal-org list reachable (GET /v1/organizations)", async () => {
    const res = await worker.fetch(req("/v1/organizations"), env as never);
    expect(res.status).not.toBe(404);
  });

  it.each([
    "/health",
    "/v1/organizations/org_x/billing/summary",
    "/v1/organizations/org_x/config/feature-flags",
  ])("keeps single-user surface %s reachable", async (path) => {
    const res = await worker.fetch(req(path), env as never);
    expect(res.status).not.toBe(404);
  });
});

describe("worker.fetch with SOLO_MODE off (baseline restored)", () => {
  const env = makeEnv(false);

  it.each([
    "/v1/organizations/org_x/members",
    "/v1/organizations/org_x/projects",
    "/v1/organizations/org_x/usage",
    "/v1/organizations/org_x/integrations",
  ])("does NOT suppress %s (reaches its facade)", async (path) => {
    const res = await worker.fetch(req(path), env as never);
    expect(res.status).not.toBe(404);
  });

  it("allows creating an org (POST /v1/organizations) in baseline", async () => {
    const res = await worker.fetch(req("/v1/organizations", "POST"), env as never);
    expect(res.status).not.toBe(404);
  });
});

// ── The profile THIS product ships ──────────────────────────────────────
//
// Up is a messenger for closed groups: a workspace has members, and an owner
// invites them (up-messenger UP2). So the committed template turns the Solo
// profile off in every environment, and the edge, configured exactly as the
// template configures it, lets the collaboration routes through to
// membership-worker.

describe("the shipped profile (wrangler.template.jsonc)", () => {
  const template = JSON.parse(
    readFileSync(resolve(TEMPLATE_DIR, "../../../apps/api-edge/wrangler.template.jsonc"), "utf-8").replace(
      /^\s*\/\/.*$/gm,
      "",
    ),
  ) as { vars: Record<string, string>; env: Record<string, { vars: Record<string, string> }> };

  it.each(["dev", "stage", "prod"])("ships SOLO_MODE off in %s", (name) => {
    expect(template.vars.SOLO_MODE).toBe("false");
    expect(template.env[name]!.vars.SOLO_MODE).toBe("false");
    expect(isSoloMode(template.env[name]!.vars as never)).toBe(false);
  });

  describe.each(["stage", "prod"])("with %s's vars", (name) => {
    function shippedEnv(membership: Fetcher) {
      return { ...makeEnv(false), ...template.env[name]!.vars, MEMBERSHIP_WORKER: membership };
    }

    function recordingMembership(): { fetcher: Fetcher; calls: Array<{ url: string; method: string; actor: string | null }> } {
      const calls: Array<{ url: string; method: string; actor: string | null }> = [];
      const fetcher = {
        fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          calls.push({
            url,
            method: init?.method ?? "GET",
            actor: new Headers(init?.headers).get("x-actor-subject-id"),
          });
          return Promise.resolve(
            Response.json({ data: { invitation: { id: "inv_1" } }, meta: { requestId: "req_inner", cursor: null } }, { status: 201 }),
          );
        },
        connect() {
          throw new Error("not implemented");
        },
      } as unknown as Fetcher;
      return { fetcher, calls };
    }

    it("an owner's invitation reaches membership-worker", async () => {
      const membership = recordingMembership();
      const res = await worker.fetch(
        new Request("https://api.test/v1/organizations/org_x/invitations", {
          method: "POST",
          headers: { authorization: `Bearer tok_owner_${name}`, "content-type": "application/json" },
          body: JSON.stringify({ email: "new.member@example.test", role: "builder" }),
        }),
        shippedEnv(membership.fetcher) as never,
      );
      expect(res.status).toBe(201);
      expect(membership.calls).toEqual([
        { url: "https://membership.internal/v1/organizations/org_x/invitations", method: "POST", actor: "usr_abc123" },
      ]);
    });

    it.each([
      ["/v1/organizations/org_x/members", "GET"],
      ["/v1/organizations/org_x/invitations", "GET"],
      ["/v1/organizations/org_x/invitations/accept", "POST"],
      ["/v1/organizations/org_x/members/mbr_y", "DELETE"],
    ])("the members and invitations surface is served: %s %s", async (path, method) => {
      const membership = recordingMembership();
      const res = await worker.fetch(
        new Request(`https://api.test${path}`, {
          method,
          headers: { authorization: `Bearer tok_member_${name}_${method}` },
          ...(method === "POST" ? { body: "{}" } : {}),
        }),
        shippedEnv(membership.fetcher) as never,
      );
      expect(res.status).not.toBe(404);
      expect(membership.calls).toHaveLength(1);
    });
  });
});
