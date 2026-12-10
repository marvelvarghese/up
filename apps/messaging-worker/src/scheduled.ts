import { createSqlExecutor } from "@saas/db/d1";
import { createStatusRepository } from "@saas/db/messaging";
import type { Env } from "./env.js";

/**
 * The Cron Trigger's work (every ten minutes): delete every Status item whose
 * 24 hours are up, in every workspace (up-messenger UP7).
 *
 * Reads never wait for this: every Status read filters `expires_at > now`, so
 * an expired item is never served even in the minutes before it is deleted.
 * The sweep is what makes "gone from the server" true, within ten minutes of
 * expiry. Bounded batches (500 rows a statement, twenty statements a run);
 * anything left over goes at the next run.
 *
 * Logs a count and nothing else: no id, no author.
 */
export async function sweepExpiredStatus(env: Env, now: Date = new Date()): Promise<number> {
  if (!env.PLATFORM_DB) return 0;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const result = await createStatusRepository(executor).deleteExpired(now);
    if (!result.ok) {
      console.error(JSON.stringify({ level: "error", msg: "status sweep failed" }));
      return 0;
    }
    if (result.value > 0) {
      // eslint-disable-next-line no-console -- a count, for the operator; nothing else
      console.log(JSON.stringify({ level: "info", msg: "status sweep", deleted: result.value }));
    }
    return result.value;
  } finally {
    await executor.dispose();
  }
}
