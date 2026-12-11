import type {
  ApproveDeviceLinkRequest,
  CreateDeviceLinkRequest,
  DeleteDeviceLinkResponse,
  DeviceLinkResponse,
  PublicDeviceLink,
} from "@saas/contracts/messaging";
import { DEVICE_LINK_LIMITS, MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createDeviceLinkRepository, type DeviceLinkRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

/** Unambiguous uppercase alphanumeric alphabet (no 0/O/1/I). */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function generateLinkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = "";
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += "-";
    out += ALPHABET[bytes[i]! % ALPHABET.length]!;
  }
  return out;
}

export function normalizeLinkCode(raw: string): string | null {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length !== 8) return null;
  const formatted = `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return CODE_RE.test(formatted) ? formatted : null;
}

function decodedBase64Length(value: string): number | null {
  if (!value || value.length % 4 !== 0 || !BASE64_RE.test(value)) return null;
  try {
    return atob(value).length;
  } catch {
    return null;
  }
}

function toPublicLink(record: DeviceLinkRecord): PublicDeviceLink {
  return {
    code: record.code,
    deviceName: record.deviceName,
    ephemeralPublicKey: record.ephemeralPublicKey,
    status: record.status,
    approverEphemeralPublicKey: record.approverEphemeralPublicKey,
    wrappedIdentity: record.wrappedIdentity,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    approvedAt: record.approvedAt,
  };
}

/** POST /v1/organizations/{org}/devices/links */
export async function handleCreateDeviceLink(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<CreateDeviceLinkRequest>;
  const fields: Record<string, string[]> = {};
  const keyLen = typeof raw.ephemeralPublicKey === "string" ? decodedBase64Length(raw.ephemeralPublicKey) : null;
  if (keyLen !== DEVICE_LINK_LIMITS.ephemeralPublicKeyBytes) {
    fields.ephemeralPublicKey = [`Must be a ${DEVICE_LINK_LIMITS.ephemeralPublicKeyBytes}-byte base64 P-256 public key`];
  }
  const deviceName = typeof raw.deviceName === "string" ? raw.deviceName.trim() : "";
  if (!deviceName || deviceName.length > MESSAGING_LIMITS.maxDeviceNameLength) {
    fields.deviceName = [`Must be 1 to ${MESSAGING_LIMITS.maxDeviceNameLength} characters`];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = createDeviceLinkRepository(executor);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEVICE_LINK_LIMITS.ttlSeconds * 1000);
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = generateLinkCode();
      const created = await repo.createLink({
        code,
        orgId,
        userId: actor.subjectId,
        ephemeralPublicKey: raw.ephemeralPublicKey!,
        deviceName,
        now,
        expiresAt,
      });
      if (created.ok) {
        const body: DeviceLinkResponse = { link: toPublicLink(created.value) };
        return successResponse(body, requestId, 201);
      }
      if (created.error.code !== "conflict") {
        return errorResponse("internal_error", "Could not create device link", 500, requestId);
      }
    }
    return errorResponse("internal_error", "Could not allocate a link code", 500, requestId);
  } finally {
    await executor.dispose();
  }
}

/** GET /v1/organizations/{org}/devices/links/{code} */
export async function handleGetDeviceLink(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  rawCode: string,
): Promise<Response> {
  const code = normalizeLinkCode(rawCode);
  if (!code) return errorResponse("not_found", "Link not found or expired", 404, requestId);
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const result = await createDeviceLinkRepository(executor).getLink(orgId, actor.subjectId, code, new Date());
    if (!result.ok) {
      if (result.error.code === "not_found") return errorResponse("not_found", "Link not found or expired", 404, requestId);
      return errorResponse("internal_error", "Could not read device link", 500, requestId);
    }
    const body: DeviceLinkResponse = { link: toPublicLink(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/** POST /v1/organizations/{org}/devices/links/{code}/approve */
export async function handleApproveDeviceLink(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  rawCode: string,
): Promise<Response> {
  const code = normalizeLinkCode(rawCode);
  if (!code) return errorResponse("not_found", "Link not found or expired", 404, requestId);

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<ApproveDeviceLinkRequest>;
  const fields: Record<string, string[]> = {};
  const keyLen =
    typeof raw.approverEphemeralPublicKey === "string" ? decodedBase64Length(raw.approverEphemeralPublicKey) : null;
  if (keyLen !== DEVICE_LINK_LIMITS.ephemeralPublicKeyBytes) {
    fields.approverEphemeralPublicKey = [
      `Must be a ${DEVICE_LINK_LIMITS.ephemeralPublicKeyBytes}-byte base64 P-256 public key`,
    ];
  }
  const wrappedLen = typeof raw.wrappedIdentity === "string" ? decodedBase64Length(raw.wrappedIdentity) : null;
  if (wrappedLen === null || wrappedLen < 28 || wrappedLen > DEVICE_LINK_LIMITS.maxWrappedIdentityBytes) {
    fields.wrappedIdentity = [`Must be 28 to ${DEVICE_LINK_LIMITS.maxWrappedIdentityBytes} bytes of base64 ciphertext`];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const result = await createDeviceLinkRepository(executor).approveLink({
      code,
      orgId,
      userId: actor.subjectId,
      approverEphemeralPublicKey: raw.approverEphemeralPublicKey!,
      wrappedIdentity: raw.wrappedIdentity!,
      now: new Date(),
    });
    if (!result.ok) {
      if (result.error.code === "not_found") {
        return errorResponse("not_found", "Link not found, already approved, or expired", 404, requestId);
      }
      return errorResponse("internal_error", "Could not approve device link", 500, requestId);
    }
    const body: DeviceLinkResponse = { link: toPublicLink(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/** DELETE /v1/organizations/{org}/devices/links/{code} */
export async function handleDeleteDeviceLink(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  rawCode: string,
): Promise<Response> {
  const code = normalizeLinkCode(rawCode);
  if (!code) return errorResponse("not_found", "Link not found", 404, requestId);
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const result = await createDeviceLinkRepository(executor).deleteLink(orgId, actor.subjectId, code);
    if (!result.ok) return errorResponse("internal_error", "Could not delete device link", 500, requestId);
    const body: DeleteDeviceLinkResponse = { deleted: result.value.deleted };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
