import type { BotsRepository } from "@saas/db/bots";

// Erasing a bot's chats (up-hardening HD-9), for the three places that do it:
// its owner deleting it, its owner's account being deleted, and the scheduled
// sweep that finishes what either left.
//
// A bot's messages live in one Durable Object per chat, so erasing them is
// one call per chat, and a bot can have any number of chats. The work is
// therefore BOUNDED (a call clears at most its budget of chats) and
// RESUMABLE (a chat's row in bots_chats is deleted only once its messages
// have been cleared, so the rows that remain are exactly the work that
// remains, whoever picks it up next).

export interface EraseDeps {
  repo: Pick<BotsRepository, "chatUsers" | "forgetChats">;
  /** Clears one chat's messages (the BotChat object). */
  clearChat: (botId: string, userId: string) => Promise<void>;
}

/** Chats cleared per page: one statement forgets a page. */
const PAGE = 50;

/** A count of Durable Object calls a request may still make. */
export interface Budget {
  left: number;
}

/**
 * Clear a bot's chats until none is left or the budget is spent. `more` says
 * chats remain; `null` means the database could not be read or written.
 */
export async function clearBotChats(deps: EraseDeps, botId: string, budget: Budget): Promise<{ cleared: number; more: boolean } | null> {
  let cleared = 0;
  for (;;) {
    if (budget.left <= 0) {
      const waiting = await deps.repo.chatUsers(botId, 1);
      if (!waiting.ok) return null;
      return { cleared, more: waiting.value.length > 0 };
    }
    const page = await deps.repo.chatUsers(botId, Math.min(PAGE, budget.left));
    if (!page.ok) return null;
    if (page.value.length === 0) return { cleared, more: false };
    for (const userId of page.value) await deps.clearChat(botId, userId);
    budget.left -= page.value.length;
    const forgotten = await deps.repo.forgetChats(botId, page.value);
    if (!forgotten.ok) return null;
    cleared += page.value.length;
  }
}
