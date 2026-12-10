/// <reference types="@cloudflare/workers-types" />
/**
 * identity-worker's internal batch lookup, and the Worker's refusal to serve
 * a request that arrives on a public hostname (up-messenger UP-6, risk UP-M).
 */

import { route } from "../../../apps/identity-worker/src/router";
import { handleInternalUsersBatch } from "../../../apps/identity-worker/src/handlers/internal-users-batch";
import { arrivedOnPublicHostname } from "../../../apps/identity-worker/src/http";
import type { Env } from "../../../apps/identity-worker/src/env";
import { createFakeRepository } from "./helpers/fake-repository";

const PATH = "/v1/internal/identity/users/batch";
const env: Env = { ENVIRONMENT: "test", DEBUG_DELIVERY: "false" };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const usr = (n: number) => `usr_${uuid(n).replace(/-/g, "")}`;

async function seeded() {
  const repo = createFakeRepository();
  const now = new Date("2026-01-01T00:00:00Z");
  await repo.createUser({ id: uuid(1), email: "Ann@Up.test", emailLower: "ann@up.test", displayName: "Ann", createdAt: now });
  await repo.createUser({ id: uuid(2), email: "bo@up.test", emailLower: "bo@up.test", createdAt: now });
  return repo;
}

function post(body: unknown, headers: Record<string, string> = { "x-internal-caller": "membership-worker" }, host = "https://identity.internal") {
  return new Request(`${host}${PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /v1/internal/identity/users/batch", () => {
  it("answers id, email, display name, about and photo for the users that exist, in one repository call", async () => {
    const repo = await seeded();
    let calls = 0;
    const counting = {
      getUsersByIds: (ids: string[]) => {
        calls++;
        return repo.getUsersByIds(ids);
      },
    };
    const response = await handleInternalUsersBatch(
      post({ userIds: [usr(1), usr(2), usr(1), usr(99), "not-an-id", "org_00000000000040008000000000000001"] }),
      env,
      "req_1",
      { repo: counting },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { users: unknown[] } };
    expect(body.data.users).toEqual([
      { id: usr(1), email: "Ann@Up.test", displayName: "Ann", about: "", photo: null },
      { id: usr(2), email: "bo@up.test", displayName: null, about: "", photo: null },
    ]);
    expect(calls).toBe(1);
  });

  it("carries nothing but those five fields", async () => {
    const repo = await seeded();
    const response = await handleInternalUsersBatch(post({ userIds: [usr(1)] }), env, "req_1", { repo });
    const body = (await response.json()) as { data: { users: Record<string, unknown>[] } };
    expect(Object.keys(body.data.users[0]!).sort()).toEqual(["about", "displayName", "email", "id", "photo"]);
  });

  it("builds a photo URL in the workspace it is asked for, and gives none without one (UP7)", async () => {
    const repo = await seeded();
    await repo.updateUserProfile(uuid(1), { about: "Back Monday", updatedAt: new Date() });
    const withPhoto = {
      getUsersByIds: async (ids: string[]) => {
        const result = await repo.getUsersByIds(ids);
        if (!result.ok) return result;
        return { ok: true as const, value: result.value.map((u) => ({ ...u, photoVersion: u.id === uuid(1) ? "abc123" : null })) };
      },
    };
    const org = "org_0000000000004000800000000000000a";
    const inOrg = await handleInternalUsersBatch(post({ userIds: [usr(1), usr(2)], orgId: org }), env, "r", { repo: withPhoto });
    const users = ((await inOrg.json()) as { data: { users: Array<Record<string, unknown>> } }).data.users;
    expect(users[0]).toMatchObject({
      about: "Back Monday",
      photo: { url: `/v1/organizations/${org}/members/${usr(1)}/photo?v=abc123`, version: "abc123" },
    });
    expect(users[1]!.photo).toBeNull();

    const noOrg = await handleInternalUsersBatch(post({ userIds: [usr(1)] }), env, "r", { repo: withPhoto });
    expect(((await noOrg.json()) as { data: { users: Array<Record<string, unknown>> } }).data.users[0]!.photo).toBeNull();

    const badOrg = await handleInternalUsersBatch(post({ userIds: [usr(1)], orgId: "nope" }), env, "r", { repo: withPhoto });
    expect(badOrg.status).toBe(422);
  });

  it.each([
    ["no caller header", {}],
    ["an unknown caller", { "x-internal-caller": "api-edge" }],
    ["an actor header instead", { "x-actor-subject-id": usr(1), "x-actor-subject-type": "user" }],
  ])("refuses %s before reading anything", async (_name, headers) => {
    const repo = await seeded();
    let calls = 0;
    const response = await handleInternalUsersBatch(post({ userIds: [usr(1)] }, headers as Record<string, string>), env, "req_1", {
      repo: { getUsersByIds: (ids: string[]) => (calls++, repo.getUsersByIds(ids)) },
    });
    expect(response.status).toBe(403);
    expect(calls).toBe(0);
  });

  it("validates the body and caps the list", async () => {
    const repo = await seeded();
    const deps = { repo };
    expect((await handleInternalUsersBatch(post("{"), env, "r", deps)).status).toBe(400);
    expect((await handleInternalUsersBatch(post({}), env, "r", deps)).status).toBe(422);
    expect((await handleInternalUsersBatch(post({ userIds: [1] }), env, "r", deps)).status).toBe(422);
    expect((await handleInternalUsersBatch(post({ userIds: Array(501).fill(usr(1)) }), env, "r", deps)).status).toBe(422);
    const empty = await handleInternalUsersBatch(post({ userIds: [] }), env, "r", deps);
    expect(((await empty.json()) as { data: { users: unknown[] } }).data.users).toEqual([]);
  });

  it("is routed for POST only", async () => {
    const get = await route(new Request(`https://identity.internal${PATH}`, { headers: { "x-internal-caller": "membership-worker" } }), env);
    expect(get.status).toBe(405);
    // Routed (403 from the handler, not 404 from the router) without the caller header.
    expect((await route(post({ userIds: [] }, {}), env)).status).toBe(403);
  });
});

describe("identity-worker refuses a request that arrives on a public hostname", () => {
  it("knows a workers.dev name from a service-binding one", () => {
    for (const host of ["up-identity-worker-stage.cookpool.workers.dev", "x.workers.dev", "WORKERS.DEV", "abc123-up-identity-worker-prod.cookpool.workers.dev"]) {
      expect([host, arrivedOnPublicHostname(new URL(`https://${host}/health`))]).toEqual([host, true]);
    }
    for (const host of ["identity.internal", "identity-worker", "localhost:8787", "workers.dev.internal", "notworkers.dev"]) {
      expect([host, arrivedOnPublicHostname(new URL(`http://${host}/health`))]).toEqual([host, false]);
    }
  });

  const PUBLIC = "https://up-identity-worker-stage.cookpool.workers.dev";
  const ORG = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";

  it.each([
    ["GET", "/health"],
    ["GET", `/v1/organizations/${ORG}/api-keys`],
    ["POST", `/v1/organizations/${ORG}/api-keys`],
    ["DELETE", `/v1/organizations/${ORG}/api-keys/key_1`],
    ["POST", PATH],
    ["GET", "/v1/auth/session"],
    ["POST", "/v1/auth/login/start"],
    ["GET", "/v1/auth/oauth/providers"],
  ])("%s %s answers 404 there, whatever identity the caller claims", async (method, path) => {
    const response = await route(
      new Request(`${PUBLIC}${path}`, {
        method,
        headers: {
          "x-actor-subject-id": usr(1),
          "x-actor-subject-type": "user",
          "x-internal-caller": "membership-worker",
          authorization: "Bearer sps_ses_x.y",
          "content-type": "application/json",
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      env,
    );
    expect(response.status).toBe(404);
  });

  it("still serves the same routes over a service binding", async () => {
    expect((await route(new Request("https://identity.internal/health"), env)).status).toBe(200);
    expect((await route(new Request("https://identity.internal/v1/auth/oauth/providers"), env)).status).toBe(200);
    // The API-key route gets as far as needing its bindings: it was not refused at the door.
    const apiKeys = await route(
      new Request(`https://identity.internal/v1/organizations/${ORG}/api-keys`, {
        headers: { "x-actor-subject-id": usr(1), "x-actor-subject-type": "user" },
      }),
      env,
    );
    expect(apiKeys.status).not.toBe(404);
  });
});
