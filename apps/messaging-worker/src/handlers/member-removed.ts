import { createSqlExecutor } from "@saas/db/d1";
import { createMemberRemovalRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import { recordDeviceEvent } from "../audit.js";
import { errorResponse, successResponse } from "../http.js";
import { revokeMailbox } from "../mailbox-client.js";
import { mailboxMissing, unavailable } from "./shared.js";

/** The fleet's own callers of the internal route. */
export const MEMBER_REMOVED_CALLERS: ReadonlySet<string> = new Set(["membership-worker"]);

export interface MemberRemovedResult {
  devicesRevoked: number;
  mailboxes: number;
  conversationsLeft: number;
  promoted: number;
  statusItems: number;
}

/**
 * End one person's messaging in one workspace (up-hardening HD-8): what
 * happens when they are removed from it or leave it.
 *
 * 1. The rows, in one atomic batch (packages/db/src/messaging/removal.ts):
 *    their devices there are revoked and lose their keys, push registrations
 *    and mesh credentials; they have left every conversation of the
 *    workspace, and a group they were the last admin of gets a new one.
 *    Rows FIRST, so that from the moment a Mailbox is emptied no send can
 *    name the device.
 * 2. Every device's Mailbox is revoked: its socket closes, the envelopes
 *    waiting for it are deleted and it refuses anything further. Every
 *    device, including ones revoked earlier, every time: revoking twice is
 *    fine, and a retry after a failure must reach the Mailboxes again.
 *
 * `null` when a Mailbox could not be reached; the rows are already done and
 * the call is idempotent, so the caller repeats it.
 */
export async function endMessagingFor(
  env: Env,
  orgId: string,
  userId: string,
  requestId: string,
  reason: "member_removed" | "membership_ended",
  now: Date = new Date(),
): Promise<MemberRemovedResult | null> {
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repository = createMemberRemovalRepository(executor);
    const devices = await repository.listDevices(orgId, userId);
    const removed = await repository.remove(orgId, userId, now);

    for (const device of removed.devicesRevoked) {
      await recordDeviceEvent(executor, {
        type: "device.revoked",
        orgId,
        actor: { subjectId: "messaging-worker", subjectType: "system" },
        deviceId: device.id,
        deviceName: device.name,
        requestId,
        occurredAt: now,
        description: `Device revoked: ${device.name}`,
        payload: { reason },
      });
    }

    let reached = 0;
    for (const deviceId of devices) {
      if (await revokeMailbox(env, orgId, deviceId)) reached += 1;
    }
    if (reached < devices.length) return null;

    return {
      devicesRevoked: removed.devicesRevoked.length,
      mailboxes: reached,
      conversationsLeft: removed.conversationsLeft,
      promoted: removed.promoted.length,
      statusItems: removed.statusItems,
    };
  } finally {
    await executor.dispose();
  }
}

/**
 * POST /v1/internal/organizations/{org}/members/{user}/removed
 *
 * Called by membership-worker, over its service binding, once a removal or a
 * leave has committed. Not a route api-edge forwards: it carries no session,
 * and the caller names itself with `x-internal-caller`. Idempotent; 503 when
 * a Mailbox could not be reached, so the caller can repeat it (and the
 * scheduled sweep repeats it for a caller that did not).
 */
export async function handleMemberRemoved(
  request: Request,
  env: Env,
  requestId: string,
  orgId: string,
  userId: string,
): Promise<Response> {
  const caller = request.headers.get("x-internal-caller");
  // An actor header means the request came the way a browser's does.
  if (!caller || !MEMBER_REMOVED_CALLERS.has(caller) || request.headers.has("x-actor-subject-id")) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (mailboxMissing(env)) return unavailable(requestId);
  try {
    const result = await endMessagingFor(env, orgId, userId, requestId, "member_removed");
    if (!result) return unavailable(requestId);
    return successResponse({ removed: result }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
