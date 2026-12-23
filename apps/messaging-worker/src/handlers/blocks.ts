import type { BlockedPerson, ListBlocksResponse, PutBlockResponse, DeleteBlockResponse } from "@saas/contracts/messaging";
import { BLOCK_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createBlockRepository, type BlockRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { bindingsMissing, unavailable } from "./shared.js";

function toPublic(record: BlockRecord): BlockedPerson {
  return { userId: record.blockedUserId, blockedAt: record.createdAt };
}

/**
 * PUT /v1/organizations/{org}/blocks/{userId} (up-safety SF-1)
 *
 * A member blocks another member of the workspace, for themselves. From then
 * on the send path leaves that person's direct messages (and so their Status
 * keys) out of the blocker's Mailboxes, and answers the sender as it always
 * does. The blocked person is not told, by this route or any other. No audit
 * event: a block is nobody else's business.
 */
export async function handlePutBlock(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  blockedUserId: string,
  now: Date = new Date(),
): Promise<Response> {
  if (blockedUserId === actor.subjectId) return validationError(requestId, { userId: ["You can't block yourself"] });
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  // Only a current member of this workspace can be blocked in it. Not knowing is not "no".
  const members = await activeMembersAmong(env, [blockedUserId], orgId, requestId);
  if (!members) return unavailable(requestId);
  if (!members.has(blockedUserId)) return errorResponse("not_found", "Not found", 404, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const blocks = createBlockRepository(executor);
    const count = await blocks.countForBlocker(orgId, actor.subjectId);
    if (!count.ok) return errorResponse("internal_error", "Could not block", 500, requestId);
    if (count.value >= BLOCK_LIMITS.max) {
      return validationError(requestId, { userId: [`You can block at most ${BLOCK_LIMITS.max} people in a workspace`] });
    }
    const saved = await blocks.block({ orgId, blockerUserId: actor.subjectId, blockedUserId, now });
    if (!saved.ok) return errorResponse("internal_error", "Could not block", 500, requestId);
    const body: PutBlockResponse = { block: toPublic(saved.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * DELETE /v1/organizations/{org}/blocks/{userId} (up-safety SF-1)
 *
 * Unblock. Works for someone who has since left the workspace, so a block
 * never outlives the member's wish to keep it.
 */
export async function handleDeleteBlock(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  blockedUserId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const removed = await createBlockRepository(executor).unblock(orgId, actor.subjectId, blockedUserId);
    if (!removed.ok) return errorResponse("internal_error", "Could not unblock", 500, requestId);
    const body: DeleteBlockResponse = { removed: removed.value.removed };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * GET /v1/organizations/{org}/blocks (up-safety SF-1)
 *
 * The caller's own block list: how a linked device, or one that was
 * restored, learns whom the member blocked elsewhere. Nobody can read
 * another member's list, and nobody can ask who has blocked them.
 */
export async function handleListBlocks(env: Env, requestId: string, actor: ActorContext, orgId: string): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const listed = await createBlockRepository(executor).listForBlocker(orgId, actor.subjectId);
    if (!listed.ok) return errorResponse("internal_error", "Could not read blocks", 500, requestId);
    const body: ListBlocksResponse = { blocks: listed.value.map(toPublic) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * An envelope id for an envelope that was handed to no Mailbox, shaped as a
 * Mailbox shapes its own (`env_` + 12 hex of the time + 20 random hex), so
 * the sender's answer looks the same whether or not they are blocked.
 */
export function unreadableEnvelopeId(sentAt: number): string {
  const random = new Uint8Array(10);
  crypto.getRandomValues(random);
  const time = Math.max(0, Math.floor(sentAt)).toString(16).padStart(12, "0");
  return `env_${time}${[...random].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Which of `recipientUserIds` have blocked `senderUserId` (up-safety SF-1).
 * The one function the send path, the mesh bridge and, later, a call's ring
 * ask before anything from `senderUserId` reaches those people.
 *
 * If the blocks cannot be read the answer is null, and the caller must not
 * deliver: a message from someone a member blocked, let through because a
 * read failed, is the larger fault. The sender retries.
 */
export async function blockersAmong(
  env: Env,
  orgId: string,
  senderUserId: string,
  recipientUserIds: readonly string[],
): Promise<Set<string> | null> {
  if (!env.PLATFORM_DB) return null;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const blockers = await createBlockRepository(executor).blockersOf(orgId, senderUserId, recipientUserIds);
    return blockers.ok ? blockers.value : null;
  } catch {
    return null;
  } finally {
    await executor.dispose();
  }
}
