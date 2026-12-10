import {
  INTERNAL_ACTIVE_MEMBERS_MAX,
  INTERNAL_ACTIVE_MEMBERS_PATH,
  type ActiveMembersResponse,
} from "@saas/contracts/people";
import type { MembershipFact } from "@saas/contracts/policy";

/**
 * Which of `subjectIds` are active members of a workspace, each with their
 * role facts, in ONE call to membership-worker (up-messenger UP-9).
 *
 * Fails closed: a missing binding, a network error, a non-2xx answer or a
 * malformed body is `{ ok: false }`.
 */
export type ActiveMembersResult = { ok: true; members: Map<string, MembershipFact[]> } | { ok: false };

export async function fetchActiveMembers(
  membershipWorker: Fetcher | undefined,
  orgId: string,
  subjectIds: string[],
  requestId: string,
): Promise<ActiveMembersResult> {
  const unique = [...new Set(subjectIds)];
  if (unique.length === 0) return { ok: true, members: new Map() };
  if (!membershipWorker || unique.length > INTERNAL_ACTIVE_MEMBERS_MAX) return { ok: false };

  let response: Response;
  try {
    response = await membershipWorker.fetch(`https://membership.internal${INTERNAL_ACTIVE_MEMBERS_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-request-id": requestId,
        "x-internal-caller": "identity-worker",
      },
      body: JSON.stringify({ orgId, subjectIds: unique }),
    });
  } catch {
    return { ok: false };
  }
  if (!response.ok) return { ok: false };

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { ok: false };
  }
  const data = (parsed as { data?: unknown } | null)?.data as ActiveMembersResponse | undefined;
  if (!data || !Array.isArray(data.members)) return { ok: false };

  const members = new Map<string, MembershipFact[]>();
  for (const member of data.members) {
    if (!member || typeof member.subjectId !== "string" || !Array.isArray(member.memberships)) return { ok: false };
    members.set(member.subjectId, member.memberships);
  }
  return { ok: true, members };
}
