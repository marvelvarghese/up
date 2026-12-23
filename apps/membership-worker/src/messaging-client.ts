import type { Env } from "./env.js";
import { orgPublicId } from "./ids.js";

/**
 * Tell messaging-worker that a person's membership of a workspace has ended
 * (up-hardening HD-8), so their devices there are revoked, they leave its
 * conversations and their mailboxes are emptied.
 *
 * Called AFTER the removal or the leave has committed, and never fails it:
 * the person is out of the workspace whatever happens here, every messaging
 * route already refuses a non-member, and messaging-worker's own scheduled
 * sweep ends the messaging of anyone this call did not reach. Two tries; the
 * route is idempotent.
 *
 * Only people have devices: an API key's removal has nothing to tell.
 */
export async function endMessagingForRemovedMember(
  env: Pick<Env, "MESSAGING_WORKER">,
  orgUuid: string,
  subject: { subjectId: string; subjectType: string },
  requestId: string,
): Promise<boolean> {
  if (subject.subjectType !== "user") return true;
  const messaging = env.MESSAGING_WORKER;
  if (!messaging) return false;
  const url = `http://messaging-worker/v1/internal/organizations/${orgPublicId(orgUuid)}/members/${encodeURIComponent(subject.subjectId)}/removed`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await messaging.fetch(url, {
        method: "POST",
        headers: { "x-request-id": requestId, "x-internal-caller": "membership-worker" },
      });
      if (response.ok) return true;
    } catch {
      // try once more
    }
  }
  console.warn(JSON.stringify({ level: "warn", msg: "membership.messaging_end_failed", requestId }));
  return false;
}
