// A person's verified mobile numbers, from identity-worker (up-bots BT-7),
// for bots open only to listed numbers. Fails closed to no numbers: an
// unreachable identity means a listed bot refuses, never that it lets anyone in.

import { INTERNAL_USERS_BATCH_PATH } from "@saas/contracts/people";

export async function fetchUserPhones(identityWorker: Fetcher | undefined, userId: string, requestId: string): Promise<string[]> {
  if (!identityWorker || !userId.startsWith("usr_")) return [];
  try {
    const response = await identityWorker.fetch(`https://identity.internal${INTERNAL_USERS_BATCH_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "bots-worker" },
      body: JSON.stringify({ userIds: [userId], includePhones: true }),
    });
    if (!response.ok) return [];
    const parsed = (await response.json()) as { data?: { users?: { id?: unknown; phones?: unknown }[] } };
    const user = parsed.data?.users?.find((u) => u.id === userId);
    return Array.isArray(user?.phones) ? user.phones.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}
