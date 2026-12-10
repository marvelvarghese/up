import type { AuthorizationContextResponse, MembershipFact } from "@saas/contracts/policy";
import {
  INTERNAL_ACTIVE_MEMBERS_MAX,
  INTERNAL_ACTIVE_MEMBERS_PATH,
  type ActiveMembersResponse,
} from "@saas/contracts/people";

export type MembershipContextResult =
  | { ok: true; memberships: MembershipFact[] }
  | { ok: false };

export async function fetchAuthorizationContext(
  membershipWorker: Fetcher,
  subjectId: string,
  subjectType: string,
  orgId: string,
  requestId: string,
): Promise<MembershipContextResult> {
  let response: Response;
  try {
    response = await membershipWorker.fetch(
      "http://membership-worker/v1/internal/membership/authorization-context",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": requestId,
        },
        body: JSON.stringify({
          subject: { type: subjectType, id: subjectId },
          orgId,
        }),
      },
    );
  } catch {
    return { ok: false };
  }

  if (!response.ok) {
    return { ok: false };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { ok: false };
  }

  if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
    return { ok: false };
  }

  const data = (parsed as { data: unknown }).data;
  if (!data || typeof data !== "object" || !("memberships" in data)) {
    return { ok: false };
  }

  const typed = data as AuthorizationContextResponse;
  if (!Array.isArray(typed.memberships)) {
    return { ok: false };
  }

  return { ok: true, memberships: typed.memberships };
}

export type ActiveMembersResult = { ok: true; members: Map<string, MembershipFact[]> } | { ok: false };

/**
 * Which of `subjectIds` are active members of the workspace, each with their
 * role facts: ONE call to membership-worker for the whole set (UP-9). Ids are
 * sent in chunks of the route's maximum, which a conversation (100 members at
 * most) never reaches. Fails closed: any error is `{ ok: false }`.
 */
export async function fetchActiveMembers(
  membershipWorker: Fetcher,
  orgId: string,
  subjectIds: string[],
  requestId: string,
): Promise<ActiveMembersResult> {
  const unique = [...new Set(subjectIds)];
  const members = new Map<string, MembershipFact[]>();
  for (let start = 0; start < unique.length; start += INTERNAL_ACTIVE_MEMBERS_MAX) {
    const chunk = unique.slice(start, start + INTERNAL_ACTIVE_MEMBERS_MAX);
    let response: Response;
    try {
      response = await membershipWorker.fetch(`http://membership-worker${INTERNAL_ACTIVE_MEMBERS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": requestId,
          "x-internal-caller": "messaging-worker",
        },
        body: JSON.stringify({ orgId, subjectIds: chunk }),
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
    for (const member of data.members) {
      if (!member || typeof member.subjectId !== "string" || !Array.isArray(member.memberships)) {
        return { ok: false };
      }
      members.set(member.subjectId, member.memberships);
    }
  }
  return { ok: true, members };
}
