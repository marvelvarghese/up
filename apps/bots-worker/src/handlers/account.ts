import type { BotsRepository } from "@saas/db/bots";
import { errorResponse, successResponse } from "../http.js";
import type { Actor } from "./registry.js";

// DELETE /v1/me/bots-data (up-bots BT-8): the edge calls it while deleting an
// account (up-launch LN-4), after messaging and before memberships.
//
//   1. every chat the person has with a bot: its messages (BotChat) cleared;
//   2. every bot the person owns: each of its chats cleared, its update
//      queue (BotInbox) emptied, then every row about it erased but its
//      number, its name and token scrubbed;
//   3. the person's chats, blocks, reports and access listings on other
//      people's bots.
//
// Idempotent: asked again after a failure part-way, it finishes the job.

export interface AccountDeps {
  repo: BotsRepository;
  now: () => Date;
  clearChat: (botId: string, userId: string) => Promise<void>;
  clearInbox: (botId: string) => Promise<void>;
}

export async function deleteMyBotsData(requestId: string, actor: Actor, deps: AccountDeps): Promise<Response> {
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can delete their account", 403, requestId);
  const footprint = await deps.repo.personalFootprint(actor.subjectId);
  if (!footprint.ok) return errorResponse("service_unavailable", "Try again in a moment", 503, requestId);

  for (const botId of footprint.value.chatsWith) await deps.clearChat(botId, actor.subjectId);
  for (const bot of footprint.value.owned) {
    for (const userId of bot.chatUsers) await deps.clearChat(bot.botId, userId);
    await deps.clearInbox(bot.botId);
    const erased = await deps.repo.eraseOwnedBot(bot.botId, deps.now());
    if (!erased.ok) return errorResponse("service_unavailable", "Try again in a moment", 503, requestId);
  }
  const rows = await deps.repo.erasePersonRows(actor.subjectId);
  if (!rows.ok) return errorResponse("service_unavailable", "Try again in a moment", 503, requestId);
  return successResponse({ bots: footprint.value.owned.length, chats: footprint.value.chatsWith.length }, requestId);
}
