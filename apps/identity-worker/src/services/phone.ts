// Sign in with a mobile number (up-phone PH-2, design §1–§4).
//
// A number is an auth identity (provider 'phone', subject E.164). A texted
// code is a row in identity_phone_challenges: six digits, stored only as
// SHA-256(challenge id ‖ code), valid five minutes, burnt after five wrong
// tries. Limits are counted from the same table: three texts per number per
// ten minutes, ten per day, twenty starts per IP per hour, and one resend per
// thirty seconds.

import type { IdentityRepository, PhoneRepository, PhoneChallengePurpose } from "@saas/db/identity";
import { PHONE_PLACEHOLDER_EMAIL_DOMAIN } from "@saas/contracts/auth";
import { hashSha256 } from "../crypto.js";
import {
  generateAuthIdentityId,
  generateChallengeId,
  generateSecurityEventId,
  generateSessionId,
  generateTokenSecret,
  generateUserId,
  buildSessionToken,
  challengePublicId,
  parseChallengePublicId,
  userPublicId,
} from "../ids.js";
import { isTestNumber, maskPhone, normalizePhone } from "../phone/number.js";
import { codeMessage, type SmsProvider } from "../phone/sms.js";
import type { RequestContext } from "./auth.js";

export const PHONE_CODE_TTL_MS = 5 * 60 * 1000;
export const PHONE_MAX_ATTEMPTS = 5;
export const PHONE_RESEND_AFTER_MS = 30 * 1000;
export const PHONE_LIMITS = {
  perNumberShort: { count: 3, windowMs: 10 * 60 * 1000 },
  perNumberDay: { count: 10, windowMs: 24 * 60 * 60 * 1000 },
  perIpHour: { count: 20, windowMs: 60 * 60 * 1000 },
} as const;
/** Texted codes a day across every number, unless SMS_DAILY_BUDGET says otherwise. */
export const PHONE_DEFAULT_DAILY_BUDGET = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DISPLAY_NAME_MAX = 64;

export type PhoneErrorCode =
  | "invalid_phone"
  | "rate_limited"
  | "sms_unavailable"
  | "sms_failed"
  | "invalid_code"
  | "code_expired"
  | "too_many_attempts"
  | "display_name_required"
  | "phone_in_use"
  | "internal_error";

export interface PhoneError {
  error: PhoneErrorCode;
  message: string;
  status: number;
  retryAfterSeconds?: number;
  attemptsLeft?: number;
}

export interface PhoneStartResult {
  challengeId: string;
  expiresAt: Date;
  resendAfter: Date;
  maskedPhone: string;
  delivery: { mode: "sms" } | { mode: "local_debug"; code: string };
}

export interface PhoneSignInResult {
  token: string;
  expiresAt: Date;
  isNewUser: boolean;
  user: { id: string; email: string; displayName: string | null };
}

export interface PhoneServiceDeps {
  repo: IdentityRepository;
  phones: PhoneRepository;
  /** null when no SMS provider is configured. */
  sms: SmsProvider | null;
  /** dev and stage: hand the code back instead of texting when there is no provider, and for test numbers. */
  debugDelivery: boolean;
  /** prod refuses test numbers outright. */
  allowTestNumbers: boolean;
  /** The console's host, for the WebOTP line; null to leave it out. */
  webOtpHost: string | null;
  now: () => Date;
  ctx?: RequestContext;
  /** Six digits; injectable for tests. */
  generateCode?: () => string;
  /** Texted codes allowed per day across every number. Defaults to PHONE_DEFAULT_DAILY_BUDGET. */
  dailyBudget?: number;
}

/** Six digits, uniform: rejection sampling over 2^32 so 10^6 divides the range evenly. */
export function generatePhoneCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return String(buf[0]! % 1_000_000).padStart(6, "0");
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function fail(error: PhoneErrorCode, message: string, status: number, extra?: Partial<PhoneError>): PhoneError {
  return { error, message, status, ...extra };
}

export function placeholderEmail(userUuid: string): string {
  return `${userPublicId(userUuid)}@${PHONE_PLACEHOLDER_EMAIL_DOMAIN}`;
}

export function createPhoneService(deps: PhoneServiceDeps) {
  const { repo, phones, now, ctx } = deps;
  const makeCode = deps.generateCode ?? generatePhoneCode;
  const dailyBudget = deps.dailyBudget ?? PHONE_DEFAULT_DAILY_BUDGET;

  function event(eventType: string, outcome: string, extra: Record<string, unknown> = {}) {
    return repo.recordSecurityEvent({
      id: generateSecurityEventId(),
      eventType,
      outcome,
      requestId: ctx?.requestId ?? null,
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      occurredAt: now(),
      ...extra,
    });
  }

  async function checkLimits(phone: string, ipHash: string | null, at: Date): Promise<PhoneError | null> {
    const latest = await phones.latestByPhone(phone);
    if (!latest.ok) return fail("internal_error", "Failed to read challenges", 500);
    if (latest.value) {
      const wait = latest.value.createdAt.getTime() + PHONE_RESEND_AFTER_MS - at.getTime();
      if (wait > 0) {
        return fail("rate_limited", "Wait a moment before asking for another code", 429, {
          retryAfterSeconds: Math.ceil(wait / 1000),
        });
      }
    }
    for (const limit of [PHONE_LIMITS.perNumberShort, PHONE_LIMITS.perNumberDay]) {
      const counted = await phones.countByPhoneSince(phone, new Date(at.getTime() - limit.windowMs));
      if (!counted.ok) return fail("internal_error", "Failed to count challenges", 500);
      if (counted.value >= limit.count) {
        return fail("rate_limited", "Too many codes for this number. Try again later", 429, {
          retryAfterSeconds: Math.ceil(limit.windowMs / 1000),
        });
      }
    }
    if (ipHash) {
      const limit = PHONE_LIMITS.perIpHour;
      const counted = await phones.countByIpSince(ipHash, new Date(at.getTime() - limit.windowMs));
      if (!counted.ok) return fail("internal_error", "Failed to count challenges", 500);
      if (counted.value >= limit.count) {
        return fail("rate_limited", "Too many codes from this network. Try again later", 429, {
          retryAfterSeconds: Math.ceil(limit.windowMs / 1000),
        });
      }
    }
    return null;
  }

  async function start(
    rawPhone: unknown,
    purpose: PhoneChallengePurpose,
    userUuid: string | null,
  ): Promise<PhoneStartResult | PhoneError> {
    const phone = normalizePhone(rawPhone);
    if (!phone) return fail("invalid_phone", "Enter a mobile number with its country code", 400);
    const test = isTestNumber(phone);
    if (test && !deps.allowTestNumbers) return fail("invalid_phone", "That number can't receive texts", 400);

    if (purpose === "add_number") {
      const existing = await repo.getAuthIdentityByProviderSubject("phone", phone);
      if (existing.ok) return fail("phone_in_use", "That number is already on an account", 409);
    }

    const at = now();
    const ipHash = ctx?.ip ? await hashSha256(`up-phone-ip:${ctx.ip}`) : null;
    const limited = await checkLimits(phone, ipHash, at);
    if (limited) {
      await event("phone.challenge.refused", limited.error, { metadata: { purpose } });
      return limited;
    }

    // Decide how the code travels before creating anything, so a number we
    // cannot text leaves no challenge behind to count against its limits.
    const debugReturn = test || (!deps.sms && deps.debugDelivery);
    if (!debugReturn && !deps.sms) {
      return fail("sms_unavailable", "Texting codes isn't set up yet", 503);
    }

    // The day's budget for texts, across every number: whatever else goes
    // wrong, the provider's bill has a ceiling. Codes that are not texted
    // (test numbers, debug delivery) are not held to it.
    const budget = debugReturn ? null : { count: dailyBudget, since: new Date(at.getTime() - DAY_MS) };
    if (budget) {
      const texted = await phones.countSince(budget.since);
      if (!texted.ok) return fail("internal_error", "Failed to count challenges", 500);
      if (texted.value >= budget.count) {
        await event("phone.challenge.refused", "daily_budget", { metadata: { purpose } });
        return fail("sms_unavailable", "We can't text codes right now. Try again later", 503);
      }
    }

    const code = makeCode();
    const challengeUuid = generateChallengeId();
    const codeHash = await hashSha256(`${challengeUuid}:${code}`);
    const expiresAt = new Date(at.getTime() + PHONE_CODE_TTL_MS);
    // The checks above chose the message; this statement is the rule. It
    // inserts only while every limit still has room, so requests that arrive
    // together cannot each pass a count and then all be texted.
    const created = await phones.createChallengeWithinLimits(
      {
        id: challengeUuid,
        phoneE164: phone,
        purpose,
        userId: userUuid,
        codeHash,
        expiresAt,
        ipHash,
        createdAt: at,
      },
      {
        resendSince: new Date(at.getTime() - PHONE_RESEND_AFTER_MS),
        perNumber: [PHONE_LIMITS.perNumberShort, PHONE_LIMITS.perNumberDay].map((limit) => ({
          count: limit.count,
          since: new Date(at.getTime() - limit.windowMs),
        })),
        perIp: { count: PHONE_LIMITS.perIpHour.count, since: new Date(at.getTime() - PHONE_LIMITS.perIpHour.windowMs) },
        global: budget,
      },
    );
    if (!created.ok) return fail("internal_error", "Failed to create the code", 500);
    if (!created.value) {
      await event("phone.challenge.refused", "rate_limited", { metadata: { purpose } });
      return fail("rate_limited", "Wait a moment before asking for another code", 429, {
        retryAfterSeconds: Math.ceil(PHONE_RESEND_AFTER_MS / 1000),
      });
    }

    if (!debugReturn) {
      const sent = await deps.sms!.send(phone, codeMessage(code, deps.webOtpHost));
      if (!sent.ok) {
        await event("phone.challenge.sms_failed", sent.reason, { challengeId: challengeUuid, metadata: { purpose } });
        return fail("sms_failed", "We couldn't text that number", 502);
      }
    }

    await event("phone.challenge.created", "success", {
      userId: userUuid,
      challengeId: challengeUuid,
      metadata: { purpose, delivery: debugReturn ? "local_debug" : "sms" },
    });

    return {
      challengeId: challengePublicId(challengeUuid),
      expiresAt,
      resendAfter: new Date(at.getTime() + PHONE_RESEND_AFTER_MS),
      maskedPhone: maskPhone(phone),
      delivery: debugReturn ? { mode: "local_debug", code } : { mode: "sms" },
    };
  }

  /** Checks a code without consuming it; counts a wrong try. */
  async function check(challengeId: unknown, code: unknown, purpose: PhoneChallengePurpose) {
    const challengeUuid = typeof challengeId === "string" ? parseChallengePublicId(challengeId) : null;
    if (!challengeUuid || typeof code !== "string" || !/^\d{6}$/.test(code)) {
      return fail("invalid_code", "That code isn't right", 400);
    }
    // One statement takes the try: it counts a wrong code only while the
    // challenge is live and under its tries, so parallel wrong codes cannot
    // get past the cap between a read and a write.
    const hash = await hashSha256(`${challengeUuid}:${code}`);
    const tried = await phones.tryCode(challengeUuid, purpose, hash, now(), PHONE_MAX_ATTEMPTS);
    if (!tried.ok) return fail("internal_error", "Failed to check the code", 500);
    if (!tried.value) {
      // No try was taken. Say why; this read decides nothing.
      const found = await phones.getChallenge(challengeUuid);
      if (!found.ok || found.value.purpose !== purpose) return fail("invalid_code", "That code isn't right", 400);
      if (found.value.consumedAt || found.value.expiresAt.getTime() <= now().getTime()) {
        return fail("code_expired", "That code has expired. Ask for a new one", 410);
      }
      return fail("too_many_attempts", "Too many wrong codes. Ask for a new one", 429);
    }
    const challenge = tried.value;
    if (!timingSafeEqualHex(hash, challenge.codeHash)) {
      const used = challenge.attempts;
      await event("phone.verify.failed", "invalid_code", { challengeId: challengeUuid });
      if (used >= PHONE_MAX_ATTEMPTS) return fail("too_many_attempts", "Too many wrong codes. Ask for a new one", 429);
      return fail("invalid_code", "That code isn't right", 400, { attemptsLeft: PHONE_MAX_ATTEMPTS - used });
    }
    return challenge;
  }

  async function createSession(userUuid: string, challengeUuid: string, isNewUser: boolean) {
    const sessionUuid = generateSessionId();
    const secret = generateTokenSecret();
    const at = now();
    const expiresAt = new Date(at.getTime() + SESSION_TTL_MS);
    const session = await repo.createSession({
      id: sessionUuid,
      userId: userUuid,
      tokenHash: await hashSha256(secret),
      expiresAt,
      createdAt: at,
    });
    if (!session.ok) return null;
    await event("session.created", "success", {
      userId: userUuid,
      sessionId: sessionUuid,
      challengeId: challengeUuid,
      metadata: { method: "sms_code", newUser: isNewUser },
    });
    return { token: buildSessionToken(sessionUuid, secret), expiresAt };
  }

  return {
    start: (phone: unknown) => start(phone, "sign_in", null),
    startAdd: (phone: unknown, userUuid: string) => start(phone, "add_number", userUuid),

    async verify(challengeId: unknown, code: unknown, displayName: unknown): Promise<PhoneSignInResult | PhoneError> {
      const checked = await check(challengeId, code, "sign_in");
      if ("error" in checked) return checked;
      const phone = checked.phoneE164;

      const identity = await repo.getAuthIdentityByProviderSubject("phone", phone);
      let userUuid: string;
      let isNewUser = false;
      if (identity.ok) {
        userUuid = identity.value.userId;
      } else {
        // A new account needs a name. The code stays valid so the page can
        // send it again with the name.
        const name = typeof displayName === "string" ? displayName.trim() : "";
        if (!name || name.length > DISPLAY_NAME_MAX) {
          return fail("display_name_required", "Tell us your name to finish", 422);
        }
        const consumed = await phones.consumeChallenge(checked.id, now());
        if (!consumed.ok) return fail("code_expired", "That code has expired. Ask for a new one", 410);
        userUuid = generateUserId();
        const email = placeholderEmail(userUuid);
        const user = await repo.createUser({
          id: userUuid,
          email,
          emailLower: email.toLowerCase(),
          displayName: name,
          createdAt: now(),
        });
        if (!user.ok) return fail("internal_error", "Failed to create the account", 500);
        const linked = await repo.createAuthIdentity({
          id: generateAuthIdentityId(),
          userId: userUuid,
          provider: "phone",
          subject: phone,
          metadata: { verifiedAt: now().toISOString() },
          createdAt: now(),
        });
        if (!linked.ok) {
          // Lost a race: someone else's verify created this number's account first.
          return fail("phone_in_use", "That number is already on an account", 409);
        }
        isNewUser = true;
      }

      if (!isNewUser) {
        const consumed = await phones.consumeChallenge(checked.id, now());
        if (!consumed.ok) return fail("code_expired", "That code has expired. Ask for a new one", 410);
      }

      const user = await repo.getUserById(userUuid);
      if (!user.ok) return fail("internal_error", "Failed to read the account", 500);
      if (user.value.status !== "active") return fail("invalid_code", "This account can't sign in", 403);
      const session = await createSession(userUuid, checked.id, isNewUser);
      if (!session) return fail("internal_error", "Failed to create the session", 500);
      return {
        ...session,
        isNewUser,
        user: { id: userPublicId(userUuid), email: user.value.email, displayName: user.value.displayName },
      };
    },

    async verifyAdd(challengeId: unknown, code: unknown, userUuid: string): Promise<{ phone: string } | PhoneError> {
      const checked = await check(challengeId, code, "add_number");
      if ("error" in checked) return checked;
      if (checked.userId !== userUuid) return fail("invalid_code", "That code isn't right", 400);
      const consumed = await phones.consumeChallenge(checked.id, now());
      if (!consumed.ok) return fail("code_expired", "That code has expired. Ask for a new one", 410);
      const linked = await repo.createAuthIdentity({
        id: generateAuthIdentityId(),
        userId: userUuid,
        provider: "phone",
        subject: checked.phoneE164,
        metadata: { verifiedAt: now().toISOString() },
        createdAt: now(),
      });
      if (!linked.ok) return fail("phone_in_use", "That number is already on an account", 409);
      await event("phone.added", "success", { userId: userUuid, challengeId: checked.id });
      return { phone: checked.phoneE164 };
    },
  };
}
