import {
  STATUS_ERROR_CODES,
  STATUS_LIMITS,
  type CreateStatusResponse,
  type DeleteStatusResponse,
  type ListStatusResponse,
  type StatusItemResponse,
  type StatusItemSummary,
} from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createStatusRepository, type StatusItemMeta, type StatusRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { devicePublicId, parseDevicePublicId, statusPublicId } from "../ids.js";
import { inspectBase64, readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

// Status (up-messenger UP7): updates that disappear after 24 hours.
//
//   POST   /v1/organizations/{org}/status          post one item (ciphertext)
//   GET    /v1/organizations/{org}/status          every live item, as metadata
//   GET    /v1/organizations/{org}/status/{id}     one item's ciphertext
//   DELETE /v1/organizations/{org}/status/{id}     the author takes it down
//
// END-TO-END ENCRYPTED. The server receives and serves ciphertext only. The
// item's key goes from the author's device to each member device as an
// ordinary envelope through POST …/conversations/{cnv}/messages, which takes
// any envelope type as opaque bytes (it was not changed for Status). The
// server cannot tell a Status key from a message.
//
// WHO. Every route needs an active member of the workspace (else the 404 a
// missing workspace gets). The audience is the whole workspace: every active
// member may list and fetch every live item. An item whose author has left the
// workspace is no longer listed or served. Only the author may delete one.
//
// EXPIRY. Every read filters `expires_at > now`, so an expired item is never
// returned, whatever the sweep has or has not done yet. Expired rows are
// deleted by the Worker's cron (./../scheduled.ts) and, in the workspace at
// hand, on every post and every list.
//
// NOTHING ELSE IS KEPT. No audit event and no log line records a post, a view
// or a delete: an audit entry would outlive the item it describes, and the
// table already says who posted what until it expires. Views are never sent
// to the server at all.

type StatusDeps = { now?: () => Date; repo?: StatusRepository };

const MAX_CIPHERTEXT_CHARS = Math.ceil(STATUS_LIMITS.maxCiphertextBytes / 3) * 4;

function summary(item: StatusItemMeta): StatusItemSummary {
  return {
    id: statusPublicId(item.id),
    authorUserId: item.authorUserId,
    authorDeviceId: devicePublicId(item.authorDeviceId),
    createdAt: item.createdAt.toISOString(),
    expiresAt: item.expiresAt.toISOString(),
    size: item.size,
  };
}

function withRepository<T>(env: Env, deps: StatusDeps | undefined, use: (repo: StatusRepository) => Promise<T>): Promise<T> {
  if (deps?.repo) return use(deps.repo);
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  return use(createStatusRepository(executor)).finally(() => executor.dispose());
}

/** POST /v1/organizations/{org}/status */
export async function handleCreateStatus(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deps?: StatusDeps,
): Promise<Response> {
  const parsed = await readJsonBody(request, STATUS_LIMITS.maxPostBodyBytes);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const { authorDeviceId, ciphertext } = body as { authorDeviceId?: unknown; ciphertext?: unknown };
  const fields: Record<string, string[]> = {};
  const deviceUuid = typeof authorDeviceId === "string" ? parseDevicePublicId(authorDeviceId) : null;
  if (!deviceUuid) fields.authorDeviceId = ["Must be a device id"];
  let size = 0;
  if (typeof ciphertext !== "string" || ciphertext.length === 0 || ciphertext.length > MAX_CIPHERTEXT_CHARS) {
    fields.ciphertext = [`Must be 1 to ${STATUS_LIMITS.maxCiphertextBytes} bytes of standard padded base64`];
  } else {
    const info = inspectBase64(ciphertext);
    if (!info || info.length < 1 || info.length > STATUS_LIMITS.maxCiphertextBytes) {
      fields.ciphertext = [`Must be 1 to ${STATUS_LIMITS.maxCiphertextBytes} bytes of standard padded base64`];
    } else {
      size = info.length;
    }
  }
  const unknown = Object.keys(body).filter((key) => key !== "authorDeviceId" && key !== "ciphertext");
  for (const key of unknown) fields[key] = ["Unsupported field"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const now = deps?.now?.() ?? new Date();
  const expiresAt = new Date(now.getTime() + STATUS_LIMITS.ttlSeconds * 1000);
  return withRepository(env, deps, async (repo) => {
    // Opportunistic: this workspace's expired items go first. The cron does
    // the same for every workspace; reads never depend on either.
    await repo.deleteExpired(now, { orgId, maxBatches: 1 });
    const created = await repo.create({
      id: crypto.randomUUID(),
      orgId,
      authorUserId: actor.subjectId,
      authorDeviceId: deviceUuid!,
      ciphertext: ciphertext as string,
      size,
      createdAt: now,
      expiresAt,
      maxActivePerAuthor: STATUS_LIMITS.maxActivePerAuthor,
    });
    if (!created.ok) {
      switch (created.error.kind) {
        case "limit_reached":
          return errorResponse(
            STATUS_ERROR_CODES.STATUS_LIMIT_REACHED,
            `You can have at most ${STATUS_LIMITS.maxActivePerAuthor} live Status updates in a workspace. Delete one, or wait for one to expire.`,
            409,
            requestId,
            { limit: STATUS_LIMITS.maxActivePerAuthor },
          );
        case "device_invalid":
          return errorResponse(
            STATUS_ERROR_CODES.AUTHOR_DEVICE_INVALID,
            "authorDeviceId is not one of your active devices in this workspace.",
            403,
            requestId,
          );
        default:
          return unavailable(requestId);
      }
    }
    const item = created.value;
    return successResponse<CreateStatusResponse>(
      {
        status: {
          id: statusPublicId(item.id),
          createdAt: item.createdAt.toISOString(),
          expiresAt: item.expiresAt.toISOString(),
        },
      },
      requestId,
      201,
    );
  });
}

/** GET /v1/organizations/{org}/status */
export async function handleListStatus(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deps?: StatusDeps,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const now = deps?.now?.() ?? new Date();
  return withRepository(env, deps, async (repo) => {
    await repo.deleteExpired(now, { orgId, maxBatches: 1 });
    const listed = await repo.listActive(orgId, now);
    if (!listed.ok) return unavailable(requestId);

    // Authors who have left the workspace drop out: one batch question for
    // every author at once.
    const authors = [...new Set(listed.value.map((item) => item.authorUserId))];
    const active = await activeMembersAmong(env, authors, orgId, requestId);
    if (!active) return unavailable(requestId);

    const items = listed.value.filter((item) => active.has(item.authorUserId)).map(summary);
    return successResponse<ListStatusResponse>({ items }, requestId);
  });
}

/** GET /v1/organizations/{org}/status/{id} */
export async function handleGetStatus(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  statusId: string,
  deps?: StatusDeps,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const now = deps?.now?.() ?? new Date();
  return withRepository(env, deps, async (repo) => {
    const found = await repo.getActive(orgId, statusId, now);
    if (!found.ok) {
      return found.error.kind === "not_found"
        ? errorResponse("not_found", "Not found", 404, requestId)
        : unavailable(requestId);
    }
    const item = found.value;
    if (item.authorUserId !== actor.subjectId) {
      const active = await activeMembersAmong(env, [item.authorUserId], orgId, requestId);
      if (!active) return unavailable(requestId);
      if (!active.has(item.authorUserId)) return errorResponse("not_found", "Not found", 404, requestId);
    }
    return successResponse<StatusItemResponse>({ item: { ...summary(item), ciphertext: item.ciphertext } }, requestId);
  });
}

/** DELETE /v1/organizations/{org}/status/{id}: the author only. */
export async function handleDeleteStatus(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  statusId: string,
  deps?: StatusDeps,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const now = deps?.now?.() ?? new Date();
  return withRepository(env, deps, async (repo) => {
    const deleted = await repo.deleteByAuthor(orgId, statusId, actor.subjectId, now);
    if (!deleted.ok) {
      switch (deleted.error.kind) {
        case "not_found":
          return errorResponse("not_found", "Not found", 404, requestId);
        case "not_author":
          return errorResponse("forbidden", "Only the member who posted a Status update can delete it.", 403, requestId);
        default:
          return unavailable(requestId);
      }
    }
    return successResponse<DeleteStatusResponse>({ status: { id: statusPublicId(statusId), deleted: true } }, requestId);
  });
}
