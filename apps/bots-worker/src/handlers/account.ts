import type { BotsRepository } from "@saas/db/bots";
import { errorResponse, successResponse } from "../http.js";
import { clearBotChats, type Budget } from "./erase.js";
import type { Actor } from "./registry.js";

// DELETE /v1/me/bots-data (up-bots BT-8): the edge calls it while deleting an
// account (up-launch LN-4), after messaging and before memberships.
//
//   1. every chat the person has with a bot: its messages (BotChat) cleared,
//      then its row forgotten;
//   2. every bot the person owns or owned: retired (every row about it but
//      its number; its names scrubbed, its token dead), its update queue,
//      webhook and webhook secret (BotInbox) erased, then each of its chats
//      cleared and forgotten;
//   3. the person's blocks, reports and access listings on other people's
//      bots.
//
// BOUNDED AND RESUMABLE (HD-9). Each chat is a Durable Object, so a call
// makes at most ERASE_CALLS_PER_REQUEST of them; with more to do it answers
// 503 ("try again") having kept what it did: a cleared chat's row is gone, so
// the next call starts where this one stopped. Idempotent.

export interface AccountDeps {
  repo: BotsRepository;
  now: () => Date;
  clearChat: (botId: string, userId: string) => Promise<void>;
  /** Erases a bot's update queue, webhook and webhook secret. */
  eraseInbox: (botId: string) => Promise<void>;
}

/** Durable Object calls one request makes at most. */
export const ERASE_CALLS_PER_REQUEST = 300;

export async function deleteMyBotsData(requestId: string, actor: Actor, deps: AccountDeps): Promise<Response> {
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can delete their account", 403, requestId);
  const again = () => errorResponse("service_unavailable", "Try again in a moment", 503, requestId);
  const budget: Budget = { left: ERASE_CALLS_PER_REQUEST };

  // 1. Their own chats, a page at a time.
  let chats = 0;
  for (;;) {
    const footprint = await deps.repo.personalFootprint(actor.subjectId, Math.min(50, Math.max(1, budget.left)));
    if (!footprint.ok) return again();
    if (footprint.value.chatsWith.length === 0) break;
    if (budget.left <= 0) return again();
    for (const botId of footprint.value.chatsWith) {
      await deps.clearChat(botId, actor.subjectId);
      budget.left -= 1;
      const forgotten = await deps.repo.forgetChats(botId, [actor.subjectId]);
      if (!forgotten.ok) return again();
      chats += 1;
    }
  }

  // 2. Their bots, deleted ones included: one may still have chats to clear.
  const footprint = await deps.repo.personalFootprint(actor.subjectId, 1);
  if (!footprint.ok) return again();
  for (const botId of footprint.value.owned) {
    const retired = await deps.repo.retireBot(botId, deps.now());
    if (!retired.ok) return again();
    if (budget.left <= 0) return again();
    await deps.eraseInbox(botId);
    budget.left -= 1;
    const cleared = await clearBotChats(deps, botId, budget);
    if (!cleared || cleared.more) return again();
  }

  // 3. What is about them on other people's bots.
  const rows = await deps.repo.erasePersonRows(actor.subjectId);
  if (!rows.ok) return again();
  return successResponse({ bots: footprint.value.owned.length, chats }, requestId);
}
