/// <reference types="@cloudflare/workers-types" />
/**
 * Sign-in codes expire and lock (up-hardening HD-5), against a REAL SQLite
 * engine with every migration applied. The rules live in SQL statements, and
 * an in-memory fake that re-implements them proves nothing about the SQL, so
 * nothing here uses one.
 */
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): { all(...params: never[]): unknown[]; get(...params: never[]): unknown; run(...params: never[]): unknown };
}
const SQLITE = "node:sqlite";
const { DatabaseSync } = (await import(SQLITE)) as { DatabaseSync: new (path: string) => DatabaseSync };
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createIdentityRepository, createPhoneRepository, LOGIN_CODE_MAX_ATTEMPTS } from "@saas/db/identity";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "../../../apps/identity-worker/src/env";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: crypto.webcrypto });
}

import { handlePhone, smsDailyBudget } from "../../../apps/identity-worker/src/handlers/phone";
import type { SmsProvider } from "../../../apps/identity-worker/src/phone/sms";
import { generatePhoneCode, PHONE_LIMITS, PHONE_MAX_ATTEMPTS } from "../../../apps/identity-worker/src/services/phone";
import { createAuthService } from "../../../apps/identity-worker/src/services/auth";
import { isAllowedReturnTo } from "../../../apps/identity-worker/src/oauth/config";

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

function otherCode(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

describe("emailed sign-in codes (HD-5)", () => {
  let db: DatabaseSync;
  let clock: Date;

  beforeEach(() => {
    db = migrated();
    clock = new Date("2026-12-23T10:00:00.000Z");
  });

  function auth() {
    return createAuthService({ repo: createIdentityRepository(createSqlExecutor(binding(db))), now: () => clock });
  }

  async function started() {
    const start = await auth().startLogin("asha@example.com");
    if ("error" in start) throw new Error(start.message);
    return start;
  }

  function attempts(): number {
    return (db.prepare("SELECT attempts FROM identity_login_challenges").get() as { attempts: number }).attempts;
  }

  it("signs in with the right code, once", async () => {
    const start = await started();
    const done = await auth().completeLogin(start.challengeId, start.rawCode);
    expect("error" in done).toBe(false);
    const again = await auth().completeLogin(start.challengeId, start.rawCode);
    expect(again).toMatchObject({ error: "precondition_failed", message: "Challenge has already been used" });
  });

  it("refuses the right code once the challenge has expired", async () => {
    const start = await started();
    clock = new Date(start.expiresAt.getTime() + 1);
    const late = await auth().completeLogin(start.challengeId, start.rawCode);
    expect(late).toMatchObject({ error: "precondition_failed", message: "Challenge has expired" });
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_sessions").get() as { n: number }).n).toBe(0);
    // An expired challenge is never consumed.
    expect((db.prepare("SELECT consumed_at FROM identity_login_challenges").get() as { consumed_at: string | null }).consumed_at).toBeNull();
  });

  it("accepts the code up to the moment it expires, and not at it", async () => {
    const start = await started();
    clock = new Date(start.expiresAt.getTime());
    expect(await auth().completeLogin(start.challengeId, start.rawCode)).toMatchObject({ error: "precondition_failed" });
    clock = new Date(start.expiresAt.getTime() - 1);
    expect("error" in (await auth().completeLogin(start.challengeId, start.rawCode))).toBe(false);
  });

  it("counts wrong codes and stops accepting any code after five", async () => {
    const start = await started();
    const wrong = otherCode(start.rawCode);
    for (let i = 1; i < LOGIN_CODE_MAX_ATTEMPTS; i++) {
      expect(await auth().completeLogin(start.challengeId, wrong)).toMatchObject({ error: "not_found" });
      expect(attempts()).toBe(i);
    }
    const fifth = await auth().completeLogin(start.challengeId, wrong);
    expect(fifth).toMatchObject({ error: "precondition_failed", message: "Too many wrong codes. Ask for a new one" });
    expect(attempts()).toBe(LOGIN_CODE_MAX_ATTEMPTS);

    const right = await auth().completeLogin(start.challengeId, start.rawCode);
    expect(right).toMatchObject({ error: "precondition_failed", message: "Too many wrong codes. Ask for a new one" });
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_sessions").get() as { n: number }).n).toBe(0);
  });

  it("gives a hundred requests at once five tries between them", async () => {
    const start = await started();
    const wrong = otherCode(start.rawCode);
    const results = await Promise.all(Array.from({ length: 100 }, () => auth().completeLogin(start.challengeId, wrong)));
    expect(results.filter((r) => "error" in r && r.error === "not_found")).toHaveLength(LOGIN_CODE_MAX_ATTEMPTS - 1);
    expect(attempts()).toBe(LOGIN_CODE_MAX_ATTEMPTS);
    expect(await auth().completeLogin(start.challengeId, start.rawCode)).toMatchObject({ error: "precondition_failed" });
  });

  it("does not count the right code as a try", async () => {
    const start = await started();
    await auth().completeLogin(start.challengeId, otherCode(start.rawCode));
    expect("error" in (await auth().completeLogin(start.challengeId, start.rawCode))).toBe(false);
    expect(attempts()).toBe(1);
  });

  it("the statement itself refuses: no read decides", async () => {
    // Straight at the repository, with the clock past expiry and the row
    // untouched by any earlier read.
    const repo = createIdentityRepository(createSqlExecutor(binding(db)));
    const start = await started();
    const row = db.prepare("SELECT id, code_hash FROM identity_login_challenges").get() as { id: string; code_hash: string };
    const late = await repo.consumeLoginChallenge(row.id, row.code_hash, new Date(start.expiresAt.getTime() + 60_000));
    expect(late).toEqual({ ok: false, error: { kind: "expired" } });
    expect(await repo.consumeLoginChallenge("00000000-0000-4000-8000-000000000000", row.code_hash, clock)).toEqual({
      ok: false,
      error: { kind: "not_found" },
    });
  });
});

describe("texted codes under parallel requests (HD-5)", () => {
  const REAL = "+447700900123";
  let db: DatabaseSync;
  let clock: Date;
  let texts: string[];
  let codes: string[];
  let env: Env;

  beforeEach(() => {
    db = migrated();
    clock = new Date("2026-12-23T10:00:00.000Z");
    texts = [];
    codes = [];
    env = { ENVIRONMENT: "prod", DEBUG_DELIVERY: "false" } as Env;
  });

  const sms: SmsProvider = {
    name: "fake",
    async send(to) {
      texts.push(to);
      return { ok: true, id: "SM1" };
    },
  };

  async function call(action: "start" | "verify", body: unknown, ip = "203.0.113.9") {
    const executor = createSqlExecutor(binding(db));
    const request = new Request("https://identity.internal/v1/auth/phone/x", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify(body),
    });
    const response = await handlePhone(request, env, "req_test", action, {
      repo: createIdentityRepository(executor),
      phones: createPhoneRepository(executor),
      sms,
      now: () => clock,
      generateCode: () => {
        const code = generatePhoneCode();
        codes.push(code);
        return code;
      },
    });
    return {
      status: response.status,
      json: (await response.json()) as { data?: { challengeId?: string }; error?: { code: string; details?: { attemptsLeft?: number } } },
    };
  }

  function number(i: number): string {
    return `+4477009${String(10000 + i).slice(1)}0`.slice(0, 13);
  }

  it("the insert refuses on its own when a number's window is full", async () => {
    // Straight at the repository: the limit holds with no check in front.
    const phones = createPhoneRepository(createSqlExecutor(binding(db)));
    const limits = {
      resendSince: new Date(clock.getTime() - 1),
      perNumber: [{ count: 3, since: new Date(clock.getTime() - 600_000) }],
      perIp: { count: 20, since: new Date(clock.getTime() - 3_600_000) },
      global: null,
    };
    const made: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const at = new Date(clock.getTime() - 1000 * (10 - i));
      const result = await phones.createChallengeWithinLimits(
        { id: crypto.randomUUID(), phoneE164: REAL, purpose: "sign_in", userId: null, codeHash: "h", expiresAt: clock, ipHash: "ip", createdAt: at },
        limits,
      );
      made.push(result.ok && result.value !== null);
    }
    expect(made).toEqual([true, true, true, false, false]);
  });

  it("the insert refuses a second code inside the resend timer", async () => {
    const phones = createPhoneRepository(createSqlExecutor(binding(db)));
    const limits = { resendSince: new Date(clock.getTime() - 30_000), perNumber: [], perIp: null, global: null };
    const input = { phoneE164: REAL, purpose: "sign_in" as const, userId: null, codeHash: "h", expiresAt: clock, ipHash: null, createdAt: clock };
    const first = await phones.createChallengeWithinLimits({ ...input, id: crypto.randomUUID() }, limits);
    const second = await phones.createChallengeWithinLimits({ ...input, id: crypto.randomUUID() }, limits);
    expect(first.ok && first.value !== null).toBe(true);
    expect(second).toEqual({ ok: true, value: null });
  });

  it("the insert refuses past the per-address count and the daily budget", async () => {
    const phones = createPhoneRepository(createSqlExecutor(binding(db)));
    const base = { purpose: "sign_in" as const, userId: null, codeHash: "h", expiresAt: clock, createdAt: clock };
    const limits = (global: number | null, perIp: number) => ({
      resendSince: clock,
      perNumber: [],
      perIp: { count: perIp, since: new Date(clock.getTime() - 3_600_000) },
      global: global === null ? null : { count: global, since: new Date(clock.getTime() - 86_400_000) },
    });
    for (let i = 0; i < 2; i++) {
      const made = await phones.createChallengeWithinLimits({ ...base, id: crypto.randomUUID(), phoneE164: number(i), ipHash: "a" }, limits(null, 2));
      expect(made.ok && made.value !== null).toBe(true);
    }
    expect(await phones.createChallengeWithinLimits({ ...base, id: crypto.randomUUID(), phoneE164: number(3), ipHash: "a" }, limits(null, 2))).toEqual({ ok: true, value: null });
    // Another address is fine until the budget for the day is spent.
    const third = await phones.createChallengeWithinLimits({ ...base, id: crypto.randomUUID(), phoneE164: number(4), ipHash: "b" }, limits(3, 2));
    expect(third.ok && third.value !== null).toBe(true);
    expect(await phones.createChallengeWithinLimits({ ...base, id: crypto.randomUUID(), phoneE164: number(5), ipHash: "c" }, limits(3, 2))).toEqual({ ok: true, value: null });
  });

  it("texts one code when twenty requests for a number arrive together", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => call("start", { phone: REAL })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(texts).toHaveLength(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_phone_challenges").get() as { n: number }).n).toBe(1);
  });

  it("holds the per-address limit when many numbers are asked for at once", async () => {
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => call("start", { phone: number(i) })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(PHONE_LIMITS.perIpHour.count);
    expect(texts).toHaveLength(PHONE_LIMITS.perIpHour.count);
  });

  it("stops texting when the day's budget is spent, whatever the number or address", async () => {
    env = { ...env, SMS_DAILY_BUDGET: "3" } as Env;
    for (let i = 0; i < 3; i++) {
      expect((await call("start", { phone: number(i) }, `198.51.100.${i}`)).status).toBe(200);
    }
    const over = await call("start", { phone: number(9) }, "198.51.100.200");
    expect(over.status).toBe(503);
    expect(over.json.error!.code).toBe("sms_unavailable");
    expect(texts).toHaveLength(3);
    // A day later there is room again.
    clock = new Date(clock.getTime() + 24 * 60 * 60 * 1000 + 1000);
    expect((await call("start", { phone: number(9) }, "198.51.100.200")).status).toBe(200);
  });

  it("reads the budget from SMS_DAILY_BUDGET and ignores anything that is not a count", () => {
    expect(smsDailyBudget({ SMS_DAILY_BUDGET: "250" })).toBe(250);
    expect(smsDailyBudget({ SMS_DAILY_BUDGET: "0" })).toBe(0);
    expect(smsDailyBudget({})).toBeNull();
    expect(smsDailyBudget({ SMS_DAILY_BUDGET: "lots" })).toBeNull();
    expect(smsDailyBudget({ SMS_DAILY_BUDGET: "-1" })).toBeNull();
  });

  it("gives a hundred wrong codes at once five tries between them", async () => {
    const start = await call("start", { phone: REAL });
    const challengeId = start.json.data!.challengeId!;
    const wrong = otherCode(codes[0]!);
    const results = await Promise.all(
      Array.from({ length: 100 }, () => call("verify", { challengeId, code: wrong, displayName: "A" })),
    );
    expect(results.filter((r) => r.json.error!.code === "invalid_code")).toHaveLength(PHONE_MAX_ATTEMPTS - 1);
    expect(results.filter((r) => r.json.error!.code === "too_many_attempts")).toHaveLength(100 - (PHONE_MAX_ATTEMPTS - 1));
    expect((db.prepare("SELECT attempts FROM identity_phone_challenges").get() as { attempts: number }).attempts).toBe(PHONE_MAX_ATTEMPTS);
    const right = await call("verify", { challengeId, code: codes[0], displayName: "A" });
    expect(right.json.error!.code).toBe("too_many_attempts");
  });

  it("the try is one statement: it counts only while the challenge is live", async () => {
    const phones = createPhoneRepository(createSqlExecutor(binding(db)));
    const start = await call("start", { phone: REAL });
    expect(start.status).toBe(200);
    const row = db.prepare("SELECT id, code_hash FROM identity_phone_challenges").get() as { id: string; code_hash: string };
    const late = new Date(clock.getTime() + 5 * 60 * 1000);
    expect(await phones.tryCode(row.id, "sign_in", "wrong", late, 5)).toEqual({ ok: true, value: null });
    expect(await phones.tryCode(row.id, "add_number", "wrong", clock, 5)).toEqual({ ok: true, value: null });
    expect((db.prepare("SELECT attempts FROM identity_phone_challenges").get() as { attempts: number }).attempts).toBe(0);
    const right = await phones.tryCode(row.id, "sign_in", row.code_hash, clock, 5);
    expect(right.ok && right.value?.attempts).toBe(0);
  });
});

describe("where a sign-in may return to (HD-5)", () => {
  const origins = "https://up-web-console-next-prod.cookpool.workers.dev";
  const prod = { ENVIRONMENT: "prod", OAUTH_ALLOWED_CONSOLE_ORIGINS: origins } as Env;
  const stage = { ENVIRONMENT: "stage", OAUTH_ALLOWED_CONSOLE_ORIGINS: origins } as Env;

  it("prod returns only to the console and the native apps' own origins", () => {
    expect(isAllowedReturnTo(`${origins}/auth/callback`, prod)).toBe(true);
    expect(isAllowedReturnTo("https://localhost/auth/callback", prod)).toBe(true);
    expect(isAllowedReturnTo("capacitor://localhost/auth/callback", prod)).toBe(true);

    for (const refused of [
      "http://localhost:3000/auth/callback",
      "http://localhost/auth/callback",
      "https://localhost:8443/auth/callback",
      "http://127.0.0.1:3000/auth/callback",
      "https://127.0.0.1/auth/callback",
      "capacitor://localhost:99/auth/callback",
      "capacitor://example.com/auth/callback",
      "https://user@localhost/auth/callback",
      "https://localhost.example.com/auth/callback",
      "https://example.com/auth/callback",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect([refused, isAllowedReturnTo(refused, prod)]).toEqual([refused, false]);
    }
  });

  it("anywhere but prod a developer's localhost is accepted too", () => {
    expect(isAllowedReturnTo("http://localhost:3000/auth/callback", stage)).toBe(true);
    expect(isAllowedReturnTo("http://127.0.0.1:8788/auth/callback", stage)).toBe(true);
    expect(isAllowedReturnTo("http://localhost:3000/auth/callback", { ENVIRONMENT: "local" } as Env)).toBe(true);
    expect(isAllowedReturnTo("https://example.com/auth/callback", stage)).toBe(false);
  });
});
