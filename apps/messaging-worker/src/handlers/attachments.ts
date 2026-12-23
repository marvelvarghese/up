import {
  ATTACHMENT_ERROR_CODES,
  ATTACHMENT_LIMITS,
  type CreateAttachmentResponse,
} from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createAttachmentIndexRepository, type AttachmentIndexRepository, type AttachmentRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse } from "../http.js";
import { newAttachmentPublicId } from "../ids.js";
import { bindingsMissing, unavailable } from "./shared.js";

// Attachments (up-messenger UP5): images, files and voice notes.
//
//   POST /v1/organizations/{org}/attachments        store one ciphertext (raw body)
//   GET  /v1/organizations/{org}/attachments/{id}   fetch it back
//   DELETE /v1/organizations/{org}/attachments/{id} its uploader removes it (UP-20)
//
// END-TO-END ENCRYPTED. The body is AES-256-GCM ciphertext sealed in the
// sender's browser; its key, name, type and size go to the recipients inside
// the Signal-encrypted message that refers to it. The server sees a length.
//
// WHO. Both routes need an active member of the workspace. Any active member
// may fetch any attachment of the workspace by id: the id is 128 random bits,
// handed out only inside encrypted messages, and the bytes are useless
// without the key that travels the same way.
//
// SIZE. The upload must state its Content-Length, and a length over
// ATTACHMENT_LIMITS.maxCiphertextBytes is refused with 413 before a byte is
// read or stored. A body that turns out longer than it said is refused too.
//
// NOTHING ELSE IS KEPT. No audit event, no log line: the R2 object (keyed by
// workspace) with its uploader in custom metadata, and one database row that
// says the object exists and whose it is (messaging_attachments, HD-9), so
// that deleting an account finds its uploads without listing the bucket.
//
// GOING AWAY (UP-20). The server cannot tell which message an attachment
// belongs to, so it deletes on its uploader's word: the sender's client asks
// when its own disappearing message expires, and deleting an account deletes
// everything that account uploaded (`deleteUploadsBy`).

function objectKey(orgId: string, attachmentId: string): string {
  return `${orgId}/${attachmentId}`;
}

function storageMissing(requestId: string): Response {
  return errorResponse(
    ATTACHMENT_ERROR_CODES.ATTACHMENTS_UNAVAILABLE,
    "Attachments are not available in this environment yet.",
    503,
    requestId,
  );
}

function tooLarge(requestId: string): Response {
  return errorResponse(
    ATTACHMENT_ERROR_CODES.ATTACHMENT_TOO_LARGE,
    `An attachment can be at most ${ATTACHMENT_LIMITS.maxPlaintextBytes / (1024 * 1024)} MB.`,
    413,
    requestId,
    { limit: ATTACHMENT_LIMITS.maxPlaintextBytes },
  );
}

/** POST /v1/organizations/{org}/attachments */
export async function handleCreateAttachment(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  // The size is checked first, before authorization or storage, so an
  // oversized upload costs nothing but its headers.
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d{1,12}$/.test(declared)) {
    return errorResponse(
      ATTACHMENT_ERROR_CODES.ATTACHMENT_LENGTH_REQUIRED,
      "An attachment upload must state its Content-Length.",
      411,
      requestId,
    );
  }
  const length = Number(declared);
  if (length > ATTACHMENT_LIMITS.maxCiphertextBytes) return tooLarge(requestId);
  if (length < 1) return errorResponse("bad_request", "An attachment cannot be empty.", 400, requestId);

  if (bindingsMissing(env)) return unavailable(requestId);
  if (!env.ATTACHMENTS) return storageMissing(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength !== length) {
    if (bytes.byteLength > ATTACHMENT_LIMITS.maxCiphertextBytes) return tooLarge(requestId);
    return errorResponse("bad_request", "The body does not match its Content-Length.", 400, requestId);
  }

  const id = newAttachmentPublicId();
  // The row first: an object nobody has on record could not be found again
  // when its uploader's account is deleted. A row whose upload then fails
  // names an object that is not there, and deleting that is a no-op.
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    await createAttachmentIndexRepository(executor).record(
      { orgId, id, uploaderUserId: actor.subjectId, size: bytes.byteLength },
      new Date(),
    );
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
  await env.ATTACHMENTS.put(objectKey(orgId, id), bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: { uploader: actor.subjectId },
  });
  const data: CreateAttachmentResponse = { id, size: bytes.byteLength };
  return successResponse(data, requestId, 201);
}

/** GET /v1/organizations/{org}/attachments/{id} */
export async function handleGetAttachment(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  attachmentId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  if (!env.ATTACHMENTS) return storageMissing(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const object = await env.ATTACHMENTS.get(objectKey(orgId, attachmentId));
  if (!object) return errorResponse("not_found", "Not found", 404, requestId);
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(object.size),
      // Ciphertext, but still only for members: never in a shared cache.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "x-request-id": requestId,
    },
  });
}

/**
 * DELETE /v1/organizations/{org}/attachments/{id} — its uploader only.
 * Anyone else, and an id that is gone (deleted already, or never there),
 * get the same 404: which attachments exist is not theirs to learn. The
 * client treats 404 as done.
 */
export async function handleDeleteAttachment(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  attachmentId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  if (!env.ATTACHMENTS) return storageMissing(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const key = objectKey(orgId, attachmentId);
  const head = await env.ATTACHMENTS.head(key);
  if (!head || head.customMetadata?.uploader !== actor.subjectId) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  await env.ATTACHMENTS.delete(key);
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    await createAttachmentIndexRepository(executor).remove([{ orgId, id: attachmentId }]);
  } catch {
    // The object is gone; a row left behind names nothing and goes with the account.
  } finally {
    await executor.dispose();
  }
  return successResponse({ deleted: true }, requestId);
}

/** Uploads read from the index and deleted per page, and pages per call. */
const UPLOAD_PAGE = 500;
const UPLOAD_PAGES_PER_CALL = 10;

/**
 * Delete what `userId` uploaded (account deletion, up-launch LN-4), from the
 * index (HD-9): a page of their rows, those objects out of the bucket, those
 * rows gone, and again. Bounded: at most UPLOAD_PAGES_PER_CALL pages a call.
 * Resumable: what has been deleted is no longer listed, so the next call
 * carries on. `more` says there is more to do.
 *
 * Until the one-time backfill of older uploads has finished, uploads made
 * before the index existed are found the old way too, by listing the
 * person's workspaces (`deleteUploadsByListing`).
 */
export async function deleteUploadsBy(
  bucket: R2Bucket,
  index: AttachmentIndexRepository,
  userId: string,
  orgIds: Iterable<string>,
): Promise<{ deleted: number; more: boolean }> {
  let deleted = 0;
  let more = false;
  for (let page = 0; ; page++) {
    const refs = await index.listByUploader(userId, UPLOAD_PAGE);
    if (refs.length === 0) break;
    if (page === UPLOAD_PAGES_PER_CALL) {
      more = true;
      break;
    }
    await bucket.delete(refs.map((ref) => objectKey(ref.orgId, ref.id)));
    await index.remove(refs);
    deleted += refs.length;
  }
  if (!more && !(await index.backfillState()).done) {
    deleted += await deleteUploadsByListing(bucket, userId, orgIds);
  }
  return { deleted, more };
}

const ATTACHMENT_KEY_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(att_[0-9a-f]{32})$/;
/** Objects a backfill run reads, and how many of them it may have to ask about one by one. */
const BACKFILL_PAGE = 40;
const BACKFILL_PAGES_PER_RUN = 10;
const BACKFILL_HEADS_PER_RUN = 40;

/**
 * One run of the one-time backfill (HD-9): read the next pages of the bucket
 * and record every attachment found there with its uploader. The cursor is
 * saved after each page, so a run that stops anywhere is carried on by the
 * next; when the listing ends, the backfill is marked done and never runs
 * again. Resolves with how many objects it recorded, or `null` when there
 * was nothing to do.
 */
export async function backfillAttachmentIndex(
  bucket: R2Bucket,
  index: AttachmentIndexRepository,
  now: Date = new Date(),
): Promise<number | null> {
  let state = await index.backfillState();
  if (state.done) return null;
  let recorded = 0;
  let heads = 0;
  for (let page = 0; page < BACKFILL_PAGES_PER_RUN && heads < BACKFILL_HEADS_PER_RUN; page++) {
    const options = { limit: BACKFILL_PAGE, include: ["customMetadata"], ...(state.cursor ? { cursor: state.cursor } : {}) };
    const listed = await bucket.list(options as R2ListOptions);
    const found: AttachmentRecord[] = [];
    for (const object of listed.objects) {
      const key = ATTACHMENT_KEY_RE.exec(object.key);
      if (!key) continue; // not an attachment (a backup transfer, say)
      let uploader = object.customMetadata?.uploader;
      if (!uploader) {
        heads += 1;
        uploader = (await bucket.head(object.key))?.customMetadata?.uploader;
      }
      if (uploader) found.push({ orgId: key[1]!, id: key[2]!, uploaderUserId: uploader, size: object.size });
    }
    await index.recordMany(found, now);
    recorded += found.length;
    state = listed.truncated ? { cursor: listed.cursor, done: false } : { cursor: null, done: true };
    await index.saveBackfill(state, now);
    if (state.done) break;
  }
  return recorded;
}

/**
 * The way uploads were found before the index (HD-9), kept only until its
 * backfill has finished: lists each workspace's objects with their custom
 * metadata and deletes the uploader's. Resolves with how many went.
 */
export async function deleteUploadsByListing(bucket: R2Bucket, userId: string, orgIds: Iterable<string>): Promise<number> {
  // Every page is listed before anything is deleted, so deleting never
  // moves the listing under its own cursor.
  const mine: string[] = [];
  for (const orgId of new Set(orgIds)) {
    let cursor: string | undefined;
    do {
      // `include` is the runtime's (workers-types does not declare it yet);
      // an object listed without its metadata is asked for it one by one.
      const options = { prefix: `${orgId}/`, include: ["customMetadata"], ...(cursor ? { cursor } : {}) };
      const page = await bucket.list(options as R2ListOptions);
      for (const object of page.objects) {
        const meta = object.customMetadata ?? (await bucket.head(object.key))?.customMetadata;
        if (meta?.uploader === userId) mine.push(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  for (let i = 0; i < mine.length; i += DELETE_BATCH) await bucket.delete(mine.slice(i, i + DELETE_BATCH));
  return mine.length;
}

/** R2 deletes at most this many keys in one call. */
const DELETE_BATCH = 1000;
