/// <reference types="@cloudflare/workers-types" />
/**
 * Sign in with a mobile number (up-phone PH-2), through the handlers, against
 * a REAL SQLite engine with every migration applied: the codes, the limits,
 * the new account, the add-a-number routes and the switch's methods list.
 */
// node:sqlite's types ship with @types/node 22; this package pins 20, so the
// module is loaded by name and typed by hand (only what the test uses).
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): { all(...params: never[]): unknown[]; get(...params: never[]): unknown };
}
const SQLITE = "node:sqlite";
const { DatabaseSync } = (await import(SQLITE)) as { DatabaseSync: new (path: string) => DatabaseSync };
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createIdentityRepository, createPhoneRepository } from "@saas/db/identity";
import { D1ApiAdapter } from "@saas/db/runner";
import { isPhonePlaceholderEmail } from "@saas/contracts/auth";
import type { Env } from "../../../apps/identity-worker/src/env";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: crypto.webcrypto });
}

import { handlePhone, signInMethods } from "../../../apps/identity-worker/src/handlers/phone";
import { codeMessage, createTwilioProvider, type SmsProvider } from "../../../apps/identity-worker/src/phone/sms";
import { maskPhone, normalizePhone } from "../../../apps/identity-worker/src/phone/number";
import { generatePhoneCode } from "../../../apps/identity-worker/src/services/phone";
import { createAuthService } from "../../../apps/identity-worker/src/services/auth";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dirs = readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
  for (const dir of dirs) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }
  return db;
}

function binding(db: DatabaseSync): D1Binding {
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        all<T>() {
          return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
        },
      };
      return statement;
    },
  } as unknown as D1Binding;
}

const REAL = "+447700900123";
const TEST = "+12025550142";

interface Json {
  data?: Record<string, unknown> & { challengeId?: string; delivery?: { mode: string; code?: string } };
  error?: { code: string; message: string; details: Record<string, unknown> };
}

describe("sign in with a mobile number (PH-2)", () => {
  let db: DatabaseSync;
  let clock: Date;
  let texts: { to: string; body: string }[];
  let codes: string[];
  let sms: SmsProvider | null;
  let env: Env;

  beforeEach(() => {
    db = migrated();
    clock = new Date("2026-12-16T10:00:00.000Z");
    texts = [];
    codes = [];
    sms = {
      name: "fake",
      async send(to, body) {
        texts.push({ to, body });
        return { ok: true, id: "SM1" };
      },
    };
    env = {
      ENVIRONMENT: "stage",
      DEBUG_DELIVERY: "false",
      OAUTH_ALLOWED_CONSOLE_ORIGINS: "https://up-web-console-next-stage.cookpool.workers.dev",
    } as Env;
  });

  function deps() {
    const executor = createSqlExecutor(binding(db));
    return {
      repo: createIdentityRepository(executor),
      phones: createPhoneRepository(executor),
      sms,
      now: () => clock,
      generateCode: () => {
        const code = generatePhoneCode();
        codes.push(code);
        return code;
      },
    };
  }

  async function call(
    action: "start" | "verify" | "add_start" | "add_verify",
    body: unknown,
    opts: { token?: string; ip?: string } = {},
  ): Promise<{ status: number; json: Json; headers: Headers }> {
    const headers: Record<string, string> = { "content-type": "application/json", "cf-connecting-ip": opts.ip ?? "203.0.113.9" };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const request = new Request("https://identity.internal/v1/auth/phone/x", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const response = await handlePhone(request, env, "req_test", action, deps());
    return { status: response.status, json: (await response.json()) as Json, headers: response.headers };
  }

  function later(seconds: number) {
    clock = new Date(clock.getTime() + seconds * 1000);
  }

  it("texts a code, and the code signs a new number in with the name it gives", async () => {
    const start = await call("start", { phone: "+44 7700 900123" });
    expect(start.status).toBe(200);
    expect(start.json.data!.delivery).toEqual({ mode: "sms" });
    expect(start.json.data!.maskedPhone).toBe("+44 •••• ••0123");
    expect(texts).toHaveLength(1);
    expect(texts[0]!.to).toBe(REAL);
    expect(texts[0]!.body).toContain(`Your Up code is ${codes[0]}`);
    expect(texts[0]!.body).toContain(`@up-web-console-next-stage.cookpool.workers.dev #${codes[0]}`);

    // Only the hash is stored.
    const row = db.prepare("SELECT code_hash FROM identity_phone_challenges").get() as { code_hash: string };
    expect(row.code_hash).not.toContain(codes[0]!);

    const challengeId = start.json.data!.challengeId!;
    const noName = await call("verify", { challengeId, code: codes[0] });
    expect(noName.status).toBe(422);
    expect(noName.json.error!.code).toBe("display_name_required");

    const verified = await call("verify", { challengeId, code: codes[0], displayName: "Asha" });
    expect(verified.status).toBe(200);
    expect(verified.json.data!.isNewUser).toBe(true);
    const user = verified.json.data!.user as { email: string; displayName: string };
    expect(user.displayName).toBe("Asha");
    expect(isPhonePlaceholderEmail(user.email)).toBe(true);

    // The session works, and the number is an auth identity.
    const session = await createAuthService({ repo: deps().repo, now: () => clock }).getSession(
      verified.json.data!.token as string,
    );
    expect("error" in session).toBe(false);
    const identity = db.prepare("SELECT provider, subject FROM identity_auth_identities").all();
    expect(identity).toEqual([{ provider: "phone", subject: REAL }]);

    // The code is used up.
    const again = await call("verify", { challengeId, code: codes[0], displayName: "Asha" });
    expect(again.json.error!.code).toBe("code_expired");
  });

  it("signs an existing number in to the same account", async () => {
    const first = await call("start", { phone: REAL });
    await call("verify", { challengeId: first.json.data!.challengeId, code: codes[0], displayName: "Asha" });
    later(60);
    const second = await call("start", { phone: REAL });
    const verified = await call("verify", { challengeId: second.json.data!.challengeId, code: codes[1] });
    expect(verified.status).toBe(200);
    expect(verified.json.data!.isNewUser).toBe(false);
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_users").get() as { n: number }).n).toBe(1);
  });

  it("burns a code after five wrong tries", async () => {
    const start = await call("start", { phone: REAL });
    const challengeId = start.json.data!.challengeId;
    const wrong = codes[0] === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const r = await call("verify", { challengeId, code: wrong, displayName: "A" });
      expect(r.json.error!.code).toBe("invalid_code");
      expect(r.json.error!.details.attemptsLeft).toBe(5 - i);
    }
    const fifth = await call("verify", { challengeId, code: wrong, displayName: "A" });
    expect(fifth.json.error!.code).toBe("too_many_attempts");
    const right = await call("verify", { challengeId, code: codes[0], displayName: "A" });
    expect(right.json.error!.code).toBe("too_many_attempts");
  });

  it("expires a code after five minutes", async () => {
    const start = await call("start", { phone: REAL });
    later(301);
    const r = await call("verify", { challengeId: start.json.data!.challengeId, code: codes[0], displayName: "A" });
    expect(r.status).toBe(410);
    expect(r.json.error!.code).toBe("code_expired");
  });

  it("waits thirty seconds between texts, and refuses a fourth text in ten minutes", async () => {
    expect((await call("start", { phone: REAL })).status).toBe(200);
    const tooSoon = await call("start", { phone: REAL });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.headers.get("retry-after")).toBe("30");
    later(31);
    expect((await call("start", { phone: REAL })).status).toBe(200);
    later(31);
    expect((await call("start", { phone: REAL })).status).toBe(200);
    later(31);
    const fourth = await call("start", { phone: REAL });
    expect(fourth.status).toBe(429);
    expect(fourth.json.error!.code).toBe("rate_limited");
    expect(texts).toHaveLength(3);
    later(10 * 60);
    expect((await call("start", { phone: REAL })).status).toBe(200);
  });

  it("refuses more than twenty codes an hour from one address", async () => {
    for (let i = 0; i < 20; i++) {
      const phone = `+4477009${String(i).padStart(5, "0")}`;
      expect((await call("start", { phone })).status).toBe(200);
    }
    const r = await call("start", { phone: "+447700999999" });
    expect(r.status).toBe(429);
    expect((await call("start", { phone: "+447700999999" }, { ip: "198.51.100.7" })).status).toBe(200);
  });

  it("refuses what isn't a number", async () => {
    for (const phone of ["07700900123", "+0123456789", "+44", "hello", 447700900123]) {
      const r = await call("start", { phone });
      expect(r.status).toBe(400);
      expect(r.json.error!.code).toBe("invalid_phone");
    }
    expect(texts).toHaveLength(0);
  });

  it("hands test numbers their code instead of texting them, and prod refuses them", async () => {
    const r = await call("start", { phone: TEST });
    expect(r.json.data!.delivery).toEqual({ mode: "local_debug", code: codes[0] });
    expect(texts).toHaveLength(0);

    env = { ...env, ENVIRONMENT: "prod" } as Env;
    const prod = await call("start", { phone: "+12025550143" });
    expect(prod.status).toBe(400);
  });

  it("without a provider: hands the code back where debug delivery is on, and refuses where it isn't", async () => {
    sms = null;
    env = { ...env, DEBUG_DELIVERY: "true" } as Env;
    const debug = await call("start", { phone: REAL });
    expect(debug.json.data!.delivery).toEqual({ mode: "local_debug", code: codes[0] });

    env = { ...env, DEBUG_DELIVERY: "false", ENVIRONMENT: "prod" } as Env;
    const prod = await call("start", { phone: "+447700900124" });
    expect(prod.status).toBe(503);
    expect(prod.json.error!.code).toBe("sms_unavailable");
    // Nothing was left behind to count against the number.
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_phone_challenges WHERE phone_e164 = '+447700900124'").get() as { n: number }).n).toBe(0);
  });

  it("says so when the provider refuses the text", async () => {
    sms = { name: "fake", send: async () => ({ ok: false, reason: "twilio_400" }) };
    const r = await call("start", { phone: REAL });
    expect(r.status).toBe(502);
    expect(r.json.error!.code).toBe("sms_failed");
  });

  it("adds a number to a signed-in account, and refuses one already on another account", async () => {
    // An email account, signed in the old way.
    const auth = createAuthService({ repo: deps().repo, now: () => clock });
    const login = await auth.startLogin("ben@example.com");
    if ("error" in login) throw new Error("startLogin");
    const done = await auth.completeLogin(login.challengeId, login.rawCode);
    if ("error" in done) throw new Error("completeLogin");
    const token = done.token;

    expect((await call("add_start", { phone: REAL })).status).toBe(401);

    const start = await call("add_start", { phone: REAL }, { token });
    expect(start.status).toBe(200);
    const added = await call("add_verify", { challengeId: start.json.data!.challengeId, code: codes[0] }, { token });
    expect(added.status).toBe(200);
    expect(added.json.data).toEqual({ phone: REAL });

    // The number now signs Ben in.
    later(60);
    const signIn = await call("start", { phone: REAL });
    const verified = await call("verify", { challengeId: signIn.json.data!.challengeId, code: codes[1] });
    expect(verified.json.data!.isNewUser).toBe(false);
    expect((verified.json.data!.user as { email: string }).email).toBe("ben@example.com");

    // Someone else can't add it.
    const other = await auth.startLogin("cara@example.com");
    if ("error" in other) throw new Error("startLogin");
    const cara = await auth.completeLogin(other.challengeId, other.rawCode);
    if ("error" in cara) throw new Error("completeLogin");
    later(60);
    const taken = await call("add_start", { phone: REAL }, { token: cara.token });
    expect(taken.status).toBe(409);
    expect(taken.json.error!.code).toBe("phone_in_use");
  });

  it("does not let a sign-in code add a number, or one account's add code serve another", async () => {
    const signIn = await call("start", { phone: REAL });
    const auth = createAuthService({ repo: deps().repo, now: () => clock });
    const login = await auth.startLogin("dan@example.com");
    if ("error" in login) throw new Error("startLogin");
    const dan = await auth.completeLogin(login.challengeId, login.rawCode);
    if ("error" in dan) throw new Error("completeLogin");
    const r = await call("add_verify", { challengeId: signIn.json.data!.challengeId, code: codes[0] }, { token: dan.token });
    expect(r.json.error!.code).toBe("invalid_code");
  });
});

describe("the pieces", () => {
  it("normalises E.164 and masks it", () => {
    expect(normalizePhone("+1 (202) 555-0142")).toBe("+12025550142");
    expect(normalizePhone("+44")).toBeNull();
    expect(maskPhone("+447700900123")).toBe("+44 •••• ••0123");
    expect(maskPhone("+12025550142")).toBe("+1 •••• ••0142");
  });

  it("makes six-digit codes", () => {
    for (let i = 0; i < 200; i++) expect(generatePhoneCode()).toMatch(/^\d{6}$/);
  });

  it("reads SIGNIN_METHODS, always keeping phone", () => {
    expect(signInMethods({})).toEqual(["phone", "email", "oauth"]);
    expect(signInMethods({ SIGNIN_METHODS: "phone" })).toEqual(["phone"]);
    expect(signInMethods({ SIGNIN_METHODS: "email" })).toEqual(["phone", "email"]);
  });

  it("writes the WebOTP line only when it knows the host", () => {
    expect(codeMessage("123456", null)).toBe("Your Up code is 123456. Don't share it.");
    expect(codeMessage("123456", "up.example")).toContain("@up.example #123456");
  });

  it("sends through Twilio's Messages API with a Messaging Service", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const twilio = createTwilioProvider({
      accountSid: "AC123",
      authToken: "tok",
      messagingServiceSid: "MG456",
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ sid: "SM789" }), { status: 201 });
      }) as unknown as typeof fetch,
    });
    expect(await twilio.send("+447700900123", "hi")).toEqual({ ok: true, id: "SM789" });
    expect(calls[0]!.url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    const body = new URLSearchParams(calls[0]!.init.body as string);
    expect(body.get("To")).toBe("+447700900123");
    expect(body.get("MessagingServiceSid")).toBe("MG456");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa("AC123:tok")}`);
  });
});
