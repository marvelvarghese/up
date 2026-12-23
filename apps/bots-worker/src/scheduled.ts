import { createSqlExecutor } from "@saas/db/d1";
import { createBotsRepository } from "@saas/db/bots";
import type { Env } from "./env.js";
import { clearBotChats, type Budget } from "./handlers/erase.js";
import { objectCalls } from "./router.js";

/** Durable Object calls one run makes at most, and retired bots it looks at. */
const CALLS_PER_RUN = 400;
const BOTS_PER_RUN = 20;

/**
 * The Cron Trigger's work (every ten minutes, up-hardening HD-9): finish
 * erasing deleted bots. A deleted bot keeps the list of who has a chat with
 * it only until each of those chats has been cleared; this clears them, a
 * bounded number a run, oldest deletion first. It also erases what a bot
 * deleted before HD-9 left behind (its AI settings and wrapped keys, its
 * access list, its webhook), since deleting then only freed the name.
 *
 * Logs a count and nothing else.
 */
export async function sweepRetiredBots(env: Env): Promise<number> {
  if (!env.PLATFORM_DB || !env.BOT_CHAT || !env.BOT_INBOX) return 0;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createBotsRepository(executor);
    const pending = await repo.pendingErasures(BOTS_PER_RUN);
    if (!pending.ok || pending.value.length === 0) return 0;
    const calls = objectCalls(env.BOT_CHAT, env.BOT_INBOX);
    const budget: Budget = { left: CALLS_PER_RUN };
    let cleared = 0;
    for (const botId of pending.value) {
      if (budget.left <= 0) break;
      // Already retired unless it was deleted before deleting erased everything.
      const retired = await repo.retireBot(botId, new Date());
      if (!retired.ok) break;
      await calls.eraseInbox(botId);
      budget.left -= 1;
      const result = await clearBotChats({ repo, clearChat: calls.clearChat }, botId, budget);
      if (!result) break;
      cleared += result.cleared;
    }
    // eslint-disable-next-line no-console -- a count, for the operator; nothing else
    console.log(JSON.stringify({ level: "info", msg: "retired-bot sweep", bots: pending.value.length, chats: cleared }));
    return cleared;
  } catch {
    console.error(JSON.stringify({ level: "error", msg: "retired-bot sweep failed" }));
    return 0;
  } finally {
    await executor.dispose();
  }
}
