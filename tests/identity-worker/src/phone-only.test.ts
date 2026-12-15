/// <reference types="@cloudflare/workers-types" />
/**
 * Phone only (up-phone PH-5): SIGNIN_METHODS without email or oauth retires
 * their sign-in routes, and the page's methods list follows.
 */
import crypto from "node:crypto";
import type { Env } from "../../../apps/identity-worker/src/env";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: crypto.webcrypto });
}

import { retiredSignIn, route } from "../../../apps/identity-worker/src/router";

function env(methods?: string): Env {
  return {
    ENVIRONMENT: "test",
    DEBUG_DELIVERY: "true",
    ...(methods !== undefined ? { SIGNIN_METHODS: methods } : {}),
    GITHUB_OAUTH_CLIENT_ID: "gh",
    GITHUB_OAUTH_CLIENT_SECRET: "s",
    OAUTH_STATE_SECRET: "x".repeat(32),
    OAUTH_REDIRECT_BASE_URL: "https://api.up.test",
  } as Env;
}

async function call(method: string, path: string, e: Env, body?: unknown) {
  const init: RequestInit = { method, headers: { "content-type": "application/json" } };
  if (body) init.body = JSON.stringify(body);
  const response = await route(new Request(`https://identity.internal${path}`, init), e);
  return { status: response.status, json: (await response.json().catch(() => null)) as Record<string, any> | null };
}

describe("phone only (PH-5)", () => {
  it("names the retired method for each sign-in path", () => {
    expect(retiredSignIn("/v1/auth/login/start", ["phone"])).toBe("email");
    expect(retiredSignIn("/v1/auth/login/complete", ["phone", "oauth"])).toBe("email");
    expect(retiredSignIn("/v1/auth/oauth/github/start", ["phone"])).toBe("oauth");
    expect(retiredSignIn("/v1/auth/oauth/google/callback", ["phone", "email"])).toBe("oauth");
    expect(retiredSignIn("/v1/auth/login/start", ["phone", "email"])).toBeNull();
    expect(retiredSignIn("/v1/auth/phone/start", ["phone"])).toBeNull();
    expect(retiredSignIn("/v1/auth/session", ["phone"])).toBeNull();
  });

  it("with SIGNIN_METHODS=phone the email and OAuth routes answer 410, and the lists follow", async () => {
    const e = env("phone");
    for (const [method, path] of [
      ["POST", "/v1/auth/login/start"],
      ["POST", "/v1/auth/login/complete"],
      ["GET", "/v1/auth/oauth/github/start"],
      ["GET", "/v1/auth/oauth/github/callback"],
    ] as const) {
      const r = await call(method, path, e, method === "POST" ? { email: "a@x.com" } : undefined);
      expect([path, r.status, r.json?.error?.code]).toEqual([path, 410, "sign_in_method_retired"]);
    }
    expect((await call("GET", "/v1/auth/methods", e)).json?.data).toEqual({ methods: ["phone"] });
    expect((await call("GET", "/v1/auth/oauth/providers", e)).json?.data).toEqual({ providers: [] });
  });

  it("by default every method is on", async () => {
    const e = env(undefined);
    expect((await call("GET", "/v1/auth/methods", e)).json?.data).toEqual({ methods: ["phone", "email", "oauth"] });
    const providers = (await call("GET", "/v1/auth/oauth/providers", e)).json?.data?.providers as { id: string }[];
    expect(providers.map((p) => p.id)).toContain("github");
    // Not retired: it fails for want of a database, not with 410.
    expect((await call("POST", "/v1/auth/login/start", e, { email: "a@x.com" })).status).not.toBe(410);
  });
});
