import {
  INTERNAL_USERS_BATCH_MAX,
  INTERNAL_USERS_BATCH_PATH,
  type BatchUser,
  type BatchUsersResponse,
} from "@saas/contracts/people";

/**
 * Names and emails for a set of user ids, from identity-worker, in ONE call.
 *
 * Membership knows who is in a workspace; identity knows what they are called.
 * The directory needs both, for up to a hundred people at a time, so the ids
 * go over in a single request and come back as a map. Never one call per
 * member.
 *
 * Fails closed: a missing binding, a network error, a non-2xx answer or a
 * malformed body is `{ ok: false }`, and the caller decides what a directory
 * without names is worth (nothing: it answers 503).
 */

/** How this Worker names itself to identity-worker's internal routes. */
export const INTERNAL_CALLER = "membership-worker";

export type UsersByIdResult = { ok: true; users: Map<string, BatchUser> } | { ok: false };

export async function fetchUsersByIds(
  identityWorker: Fetcher | undefined,
  userIds: string[],
  requestId: string,
  /** The workspace (`org_…`) the answer is for; photo URLs are per workspace. */
  orgId?: string,
): Promise<UsersByIdResult> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return { ok: true, users: new Map() };
  if (!identityWorker) return { ok: false };
  if (unique.length > INTERNAL_USERS_BATCH_MAX) return { ok: false };

  let response: Response;
  try {
    response = await identityWorker.fetch(`https://identity.internal${INTERNAL_USERS_BATCH_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-request-id": requestId,
        "x-internal-caller": INTERNAL_CALLER,
      },
      body: JSON.stringify(orgId ? { userIds: unique, orgId } : { userIds: unique }),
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
  const data = (parsed as { data?: unknown } | null)?.data as BatchUsersResponse | undefined;
  if (!data || !Array.isArray(data.users)) return { ok: false };

  const users = new Map<string, BatchUser>();
  for (const user of data.users) {
    if (!user || typeof user.id !== "string" || typeof user.email !== "string") continue;
    const photo = user.photo;
    users.set(user.id, {
      id: user.id,
      email: user.email,
      displayName: typeof user.displayName === "string" ? user.displayName : null,
      about: typeof user.about === "string" ? user.about : "",
      photo:
        photo && typeof photo.url === "string" && typeof photo.version === "string"
          ? { url: photo.url, version: photo.version }
          : null,
    });
  }
  return { ok: true, users };
}
