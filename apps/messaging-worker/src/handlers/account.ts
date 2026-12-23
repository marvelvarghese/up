import { deleteTransfersOf } from "./backup-transfers.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createAttachmentIndexRepository, createMessagingAccountRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { errorResponse, successResponse } from "../http.js";
import { revokeMailbox } from "../mailbox-client.js";
import { deleteUploadsBy } from "./attachments.js";
import { mailboxMissing, unavailable } from "./shared.js";

/**
 * DELETE /v1/me/messaging-data — everything this Worker holds about the
 * caller, in every workspace (up-launch LN-4). api-edge calls it while
 * deleting an account, after checking the account can go and before
 * deleting the memberships and the account itself.
 *
 * 1. Every device's Mailbox is revoked: that closes its socket and deletes
 *    every envelope waiting for it. A Mailbox that cannot be reached stops
 *    the deletion here (503) with nothing deleted from the database, so a
 *    retry finds the same devices and tries again. Revoking twice is fine.
 * 2. Every attachment the caller uploaded is deleted from R2 (UP-20), found
 *    in pages from the index of uploads (HD-9) and at most ten pages a
 *    call: with more than that it answers 503 and the next call carries on
 *    where this one stopped. Where no bucket is bound there is nothing to
 *    delete. A failure stops here too, before the rows go.
 * 3. The rows go in one atomic batch (packages/db/src/messaging/account.ts).
 *
 * Needs no membership: the caller may already have left every workspace,
 * and this is only ever their own data. Idempotent: a second call answers
 * zeros.
 */
export async function handleDeleteMyMessagingData(env: Env, requestId: string, actor: ActorContext): Promise<Response> {
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can delete their account", 403, requestId);
  if (mailboxMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repository = createMessagingAccountRepository(executor);
    const devices = await repository.listDevices(actor.subjectId);
    for (const device of devices) {
      if (!(await revokeMailbox(env, device.orgId, device.id))) return unavailable(requestId);
    }
    if (env.ATTACHMENTS) await deleteTransfersOf(env.ATTACHMENTS, actor.subjectId);
    let attachments = 0;
    if (env.ATTACHMENTS) {
      const uploads = await deleteUploadsBy(
        env.ATTACHMENTS,
        createAttachmentIndexRepository(executor),
        actor.subjectId,
        devices.map((device) => device.orgId),
      );
      // More than one call's worth: what went is gone for good, and the
      // caller asks again (the edge answers "try again") until none is left.
      if (uploads.more) return unavailable(requestId);
      attachments = uploads.deleted;
    }
    const deleted = await repository.purge(actor.subjectId);
    return successResponse({ deleted: { ...deleted, mailboxes: devices.length, attachments } }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}
