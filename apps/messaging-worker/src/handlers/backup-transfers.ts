import { BACKUP_TRANSFER_ERROR_CODES, BACKUP_TRANSFER_LIMITS, type BackupTransferSlot } from "@saas/contracts/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse } from "../http.js";
import { bindingsMissing, unavailable } from "./shared.js";

// Phone-to-phone transfer of a chat backup (up-backup BK-4).
//
//   POST   /v1/organizations/{org}/backup-transfers        the new device opens a slot
//   PUT    /v1/organizations/{org}/backup-transfers/{id}   the old device fills it (raw body)
//   GET    /v1/organizations/{org}/backup-transfers/{id}   the new device takes it, once
//   DELETE /v1/organizations/{org}/backup-transfers/{id}   either device cancels
//
// CIPHERTEXT ONLY. The key is in the QR code the new device shows and never
// comes here; the body is a `.upbackup` file sealed under it.
//
// ONE PERSON. Every route needs the same account that opened the slot (and a
// workspace it belongs to); anyone else gets 404, as for a slot that never was.
//
// SHORT-LIVED. A slot lives 15 minutes from opening. It is deleted when it is
// taken, cancelled, found expired, or when its owner opens another; deleting
// an account deletes its slots (`deleteTransfersOf`).

const ID_RE = /^btr_[0-9a-f]{32}$/;
const PREFIX = "transfers/";

function key(userId: string, id: string): string {
  return `${PREFIX}${userId}/${id}`;
}

function newTransferId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `btr_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function gone(requestId: string): Response {
  return errorResponse("not_found", "This transfer has ended. Start again on the new device.", 404, requestId);
}

function storageMissing(requestId: string): Response {
  return errorResponse("transfers_unavailable", "Transfers are not available in this environment yet.", 503, requestId);
}

async function guard(env: Env, actor: ActorContext, orgId: string, requestId: string): Promise<Response | null> {
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can move their chats", 403, requestId);
  if (bindingsMissing(env)) return unavailable(requestId);
  if (!env.ATTACHMENTS) return storageMissing(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  return authorized.ok ? null : authorized.response;
}

/** The live slot, or null after deleting it if it has expired. */
async function live(bucket: R2Bucket, objectKey: string, now = Date.now()): Promise<R2Object | null> {
  const head = await bucket.head(objectKey);
  if (!head) return null;
  if (Number(head.customMetadata?.expiresAt ?? 0) <= now) {
    await bucket.delete(objectKey);
    return null;
  }
  return head;
}

/** POST — opens a slot, closing any other this person left open. */
export async function handleOpenTransfer(env: Env, requestId: string, actor: ActorContext, orgId: string): Promise<Response> {
  const refused = await guard(env, actor, orgId, requestId);
  if (refused) return refused;
  await deleteTransfersOf(env.ATTACHMENTS!, actor.subjectId);
  const id = newTransferId();
  const expiresAt = Date.now() + BACKUP_TRANSFER_LIMITS.ttlSeconds * 1000;
  await env.ATTACHMENTS!.put(key(actor.subjectId, id), new Uint8Array(0), {
    customMetadata: { expiresAt: String(expiresAt), state: "waiting" },
  });
  const data: BackupTransferSlot = { id, expiresAt: new Date(expiresAt).toISOString() };
  return successResponse(data, requestId, 201);
}

/** PUT — the old device's sealed history goes in the slot, once. */
export async function handleFillTransfer(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  id: string,
): Promise<Response> {
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d{1,12}$/.test(declared)) {
    return errorResponse("length_required", "A transfer must state its Content-Length.", 411, requestId);
  }
  const length = Number(declared);
  if (length > BACKUP_TRANSFER_LIMITS.maxBytes) {
    return errorResponse(BACKUP_TRANSFER_ERROR_CODES.TOO_LARGE, "This history is too large to move this way; use a backup file instead.", 413, requestId, {
      limit: BACKUP_TRANSFER_LIMITS.maxBytes,
    });
  }
  if (length < 1) return errorResponse("bad_request", "A transfer cannot be empty.", 400, requestId);
  const refused = await guard(env, actor, orgId, requestId);
  if (refused) return refused;
  if (!ID_RE.test(id)) return gone(requestId);

  const objectKey = key(actor.subjectId, id);
  const slot = await live(env.ATTACHMENTS!, objectKey);
  if (!slot) return gone(requestId);
  if (slot.customMetadata?.state !== "waiting") {
    return errorResponse(BACKUP_TRANSFER_ERROR_CODES.ALREADY_SENT, "Something was already sent to this transfer.", 409, requestId);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength !== length) return errorResponse("bad_request", "The body does not match its Content-Length.", 400, requestId);
  await env.ATTACHMENTS!.put(objectKey, bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: { expiresAt: slot.customMetadata!.expiresAt!, state: "sent" },
  });
  return successResponse({ sent: true, size: bytes.byteLength }, requestId);
}

/** GET — 409 `transfer_waiting` until the old device has sent; then the bytes, once. */
export async function handleTakeTransfer(env: Env, requestId: string, actor: ActorContext, orgId: string, id: string): Promise<Response> {
  const refused = await guard(env, actor, orgId, requestId);
  if (refused) return refused;
  if (!ID_RE.test(id)) return gone(requestId);
  const objectKey = key(actor.subjectId, id);
  const slot = await live(env.ATTACHMENTS!, objectKey);
  if (!slot) return gone(requestId);
  if (slot.customMetadata?.state !== "sent") {
    return errorResponse(BACKUP_TRANSFER_ERROR_CODES.WAITING, "Waiting for the other device.", 409, requestId);
  }
  const object = await env.ATTACHMENTS!.get(objectKey);
  if (!object) return gone(requestId);
  const bytes = await new Response(object.body).arrayBuffer();
  await env.ATTACHMENTS!.delete(objectKey);
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-request-id": requestId,
    },
  });
}

/** DELETE — either device gives up; a slot already gone is done too. */
export async function handleCancelTransfer(env: Env, requestId: string, actor: ActorContext, orgId: string, id: string): Promise<Response> {
  const refused = await guard(env, actor, orgId, requestId);
  if (refused) return refused;
  if (ID_RE.test(id)) await env.ATTACHMENTS!.delete(key(actor.subjectId, id));
  return successResponse({ deleted: true }, requestId);
}

/** Every slot this person has: closed on a new slot and when the account goes. */
export async function deleteTransfersOf(bucket: R2Bucket, userId: string): Promise<number> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `${PREFIX}${userId}/`, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) keys.push(object.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (keys.length > 0) await bucket.delete(keys);
  return keys.length;
}
