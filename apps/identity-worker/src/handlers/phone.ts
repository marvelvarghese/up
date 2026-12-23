// The phone sign-in routes (up-phone PH-2, design §4).
//
//   POST /v1/auth/phone/start       { phone }                          → a code is texted
//   POST /v1/auth/phone/verify      { challengeId, code, displayName? } → a session
//   POST /v1/auth/phone/add/start   { phone }                 (session) → a code is texted
//   POST /v1/auth/phone/add/verify  { challengeId, code }     (session) → the number is added
//   GET  /v1/auth/methods                                               → which sign-in methods are on

import type { Env } from "../env.js";
import type { IdentityRepository, PhoneRepository } from "@saas/db/identity";
import type {
  PhoneAddVerifyResponse,
  PhoneStartResponse,
  PhoneVerifyResponse,
  SignInMethod,
  SignInMethodsResponse,
} from "@saas/contracts/auth";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createPhoneRepository } from "@saas/db/identity";
import { createAuthService } from "../services/auth.js";
import { createPhoneService, type PhoneError } from "../services/phone.js";
import { smsProviderFromEnv, type SmsProvider } from "../phone/sms.js";
import { errorResponse, extractBearerToken, successResponse } from "../http.js";
import { extractRequestContext } from "../request-context.js";
import { parseUserPublicId } from "../ids.js";
import { ensurePersonalOrg } from "../solo-mode.js";

export interface HandlePhoneDeps {
  repo?: IdentityRepository;
  phones?: PhoneRepository;
  sms?: SmsProvider | null;
  now?: () => Date;
  generateCode?: () => string;
}

const ALL_METHODS: SignInMethod[] = ["phone", "email", "oauth"];

/** `SIGNIN_METHODS` (comma-separated), defaulting to all; phone is always on. */
export function signInMethods(env: Pick<Env, "SIGNIN_METHODS">): SignInMethod[] {
  const raw = (env.SIGNIN_METHODS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const chosen = raw.length === 0 ? ALL_METHODS : ALL_METHODS.filter((m) => raw.includes(m));
  return chosen.includes("phone") ? chosen : ["phone", ...chosen];
}

export function handleSignInMethods(env: Env, requestId: string): Response {
  const body: SignInMethodsResponse = { methods: signInMethods(env) };
  return successResponse(body, requestId);
}

function phoneErrorResponse(err: PhoneError, requestId: string): Response {
  const details: Record<string, unknown> = {};
  if (err.retryAfterSeconds !== undefined) details.retryAfterSeconds = err.retryAfterSeconds;
  if (err.attemptsLeft !== undefined) details.attemptsLeft = err.attemptsLeft;
  const response = errorResponse(err.error, err.message, err.status, requestId, details);
  if (err.retryAfterSeconds !== undefined) response.headers.set("retry-after", String(err.retryAfterSeconds));
  return response;
}

function webOtpHost(env: Env): string | null {
  const first = (env.OAUTH_ALLOWED_CONSOLE_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean).pop();
  if (!first) return null;
  try {
    return new URL(first).host;
  } catch {
    return null;
  }
}

/** `SMS_DAILY_BUDGET`: texted codes a day across every number; null when unset or not a count. */
export function smsDailyBudget(env: Pick<Env, "SMS_DAILY_BUDGET">): number | null {
  const raw = (env.SMS_DAILY_BUDGET ?? "").trim();
  if (!/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handlePhone(
  request: Request,
  env: Env,
  requestId: string,
  action: "start" | "verify" | "add_start" | "add_verify",
  deps?: HandlePhoneDeps,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  if (!deps?.repo && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = deps?.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps?.repo ?? createIdentityRepository(executor!);
    const phones = deps?.phones ?? createPhoneRepository(executor!);
    const now = deps?.now ?? (() => new Date());
    const ctx = extractRequestContext(request, requestId);
    const service = createPhoneService({
      repo,
      phones,
      sms: deps?.sms !== undefined ? deps.sms : smsProviderFromEnv(env),
      debugDelivery: env.DEBUG_DELIVERY === "true",
      allowTestNumbers: env.ENVIRONMENT !== "prod",
      webOtpHost: webOtpHost(env),
      now,
      ctx,
      ...(deps?.generateCode ? { generateCode: deps.generateCode } : {}),
      ...(smsDailyBudget(env) !== null ? { dailyBudget: smsDailyBudget(env)! } : {}),
    });

    // The add routes act for the signed-in person.
    let userUuid: string | null = null;
    if (action === "add_start" || action === "add_verify") {
      const token = extractBearerToken(request);
      if (!token) return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
      const session = await createAuthService({ repo, now, ctx }).getSession(token);
      if ("error" in session) return errorResponse("unauthenticated", session.message, 401, requestId);
      userUuid = parseUserPublicId(session.user.id);
      if (!userUuid) return errorResponse("unauthenticated", "Session not found", 401, requestId);
    }

    if (action === "start" || action === "add_start") {
      const result = action === "start" ? await service.start(body.phone) : await service.startAdd(body.phone, userUuid!);
      if ("error" in result) return phoneErrorResponse(result, requestId);
      const response: PhoneStartResponse = {
        challengeId: result.challengeId,
        expiresAt: result.expiresAt.toISOString(),
        resendAfter: result.resendAfter.toISOString(),
        maskedPhone: result.maskedPhone,
        delivery: result.delivery,
      };
      return successResponse(response, requestId);
    }

    if (action === "add_verify") {
      const result = await service.verifyAdd(body.challengeId, body.code, userUuid!);
      if ("error" in result) return phoneErrorResponse(result, requestId);
      const response: PhoneAddVerifyResponse = { phone: result.phone };
      return successResponse(response, requestId);
    }

    const result = await service.verify(body.challengeId, body.code, body.displayName);
    if ("error" in result) return phoneErrorResponse(result, requestId);
    await ensurePersonalOrg(env, requestId, result.user);
    const response: PhoneVerifyResponse = {
      token: result.token,
      tokenType: "bearer",
      expiresAt: result.expiresAt.toISOString(),
      user: result.user,
      isNewUser: result.isNewUser,
    };
    return successResponse(response, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
