import type {
  IssueMeshCredentialRequest,
  MeshCredential,
  MeshCredentialClaims,
  MeshRevocationClaims,
  OfflinePackDevice,
  OfflinePackResponse,
} from "@saas/contracts/messaging";
import { MESH_BRIDGE_LIMITS, MESH_ERROR_CODES, MESH_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeshRepository, createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { recordDeviceEvent, recordMeshPackEvent } from "../audit.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { devicePublicId, orgPublicId } from "../ids.js";
import { base64ToBytes, meshSigner, type MeshSigner } from "../mesh-signing.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, repositoryError, unavailable } from "./shared.js";

const DAY_MS = 86_400_000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function meshUnavailable(requestId: string): Response {
  return errorResponse(MESH_ERROR_CODES.unavailable, "The mesh is not configured in this environment", 503, requestId);
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/**
 * POST /v1/organizations/{org}/devices/{dev}/mesh-credential
 *
 * Issue (or re-issue, with a new link key) the credential that lets this
 * device into its workspace's mesh (up-mesh design §3). Only the member who
 * owns the active device may ask; a device of someone else, a revoked device
 * and an id that names nothing all answer the same 404.
 */
export async function handleIssueMeshCredential(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<IssueMeshCredentialRequest>;
  const linkKey = typeof raw.linkKey === "string" ? raw.linkKey.trim() : "";
  let linkKeyOk = false;
  if (BASE64_RE.test(linkKey)) {
    try {
      linkKeyOk = base64ToBytes(linkKey).length === MESH_LIMITS.linkKeyBytes;
    } catch {
      linkKeyOk = false;
    }
  }
  if (!linkKeyOk) {
    return validationError(requestId, { linkKey: [`Must be base64 of a ${MESH_LIMITS.linkKeyBytes}-byte X25519 public key`] });
  }
  // MS-10: the Ed25519 key the device signs its mesh envelopes with, so a bridge can hand them over.
  let signKey: string | null = null;
  if (raw.signKey !== undefined) {
    const candidate = typeof raw.signKey === "string" ? raw.signKey.trim() : "";
    let signKeyOk = false;
    if (BASE64_RE.test(candidate)) {
      try {
        const bytes = base64ToBytes(candidate);
        signKeyOk = bytes.length === MESH_BRIDGE_LIMITS.signKeyBytes;
        // It must be a usable Ed25519 public key.
        if (signKeyOk) await crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, false, ["verify"]);
      } catch {
        signKeyOk = false;
      }
    }
    if (!signKeyOk) {
      return validationError(requestId, { signKey: [`Must be base64 of a ${MESH_BRIDGE_LIMITS.signKeyBytes}-byte Ed25519 public key`] });
    }
    signKey = candidate;
  }

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const signer = await meshSigner(env);
  if (!signer) return meshUnavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const device = await createMessagingRepository(executor).findActiveDevice(orgId, deviceId);
    if (!device.ok) return repositoryError(device.error, requestId);
    if (device.value.userId !== actor.subjectId) return errorResponse("not_found", "Not found", 404, requestId);

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + MESH_LIMITS.credentialLifetimeDays * DAY_MS);
    const saved = await createMeshRepository(executor).upsertCredential({
      deviceId,
      orgId,
      userId: actor.subjectId,
      linkKey,
      signKey,
      keyId: signer.keyId,
      issuedAt,
      expiresAt,
    });
    if (!saved.ok) return errorResponse("internal_error", "Could not issue the mesh credential", 500, requestId);

    const claims: MeshCredentialClaims = {
      v: 1,
      org: orgPublicId(orgId),
      user: actor.subjectId,
      device: devicePublicId(deviceId),
      identityKey: device.value.identityKey,
      linkKey,
      kid: signer.keyId,
      iat: seconds(issuedAt),
      exp: seconds(expiresAt),
    };
    const signed = await signer.sign(claims);
    const body: MeshCredential = { ...signed, claims };

    await recordDeviceEvent(executor, {
      type: "mesh.credential_issued",
      orgId,
      actor,
      deviceId,
      deviceName: device.value.name,
      requestId,
      occurredAt: issuedAt,
      description: `Mesh credential issued for device ${device.value.name}`,
      payload: { keyId: signer.keyId, expiresAt: expiresAt.toISOString() },
    });
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * GET /v1/organizations/{org}/mesh/offline-pack
 *
 * Everything a phone needs to talk to its workspace with no server (design
 * §5): the signing keys, every active device's identity key, signed prekey
 * and Kyber last-resort prekey (no one-time prekey is read or spent), and
 * the server-signed list of devices revoked in the last credential lifetime.
 * Any active member may fetch it: it holds only public keys of members they
 * can already message.
 */
export async function handleOfflinePack(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const signer = await meshSigner(env);
  if (!signer) return meshUnavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const rows = await createMeshRepository(executor).readOfflinePack(
      orgId,
      new Date(now.getTime() - MESH_LIMITS.revocationWindowDays * DAY_MS),
    );
    if (!rows.ok) return errorResponse("internal_error", "Could not read the offline pack", 500, requestId);

    const devices: OfflinePackDevice[] = [];
    for (const device of rows.value.devices) {
      // A device that never uploaded both keys cannot be reached offline.
      if (!device.signedPreKey || !device.kyberLastResortPreKey) continue;
      devices.push({
        userId: device.userId,
        deviceId: devicePublicId(device.deviceId),
        deviceNumber: device.deviceNumber,
        registrationId: device.registrationId,
        identityKey: device.identityKey,
        signedPreKey: device.signedPreKey,
        kyberLastResortPreKey: device.kyberLastResortPreKey,
      });
    }

    const body: OfflinePackResponse = {
      org: orgPublicId(orgId),
      generatedAt: now.toISOString(),
      signingKeys: [{ keyId: signer.keyId, publicKey: signer.publicKey }],
      devices,
      revocations: await revocationList(signer, orgId, rows.value.revokedDeviceIds, now),
    };

    await recordMeshPackEvent(executor, {
      orgId,
      actor,
      requestId,
      occurredAt: now,
      payload: { devices: devices.length, revoked: rows.value.revokedDeviceIds.length },
    });
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

async function revocationList(signer: MeshSigner, orgId: string, revoked: string[], now: Date) {
  const claims: MeshRevocationClaims = {
    v: 1,
    org: orgPublicId(orgId),
    kid: signer.keyId,
    iat: seconds(now),
    devices: revoked.map(devicePublicId),
  };
  return { ...(await signer.sign(claims)), claims };
}
