import type { Env } from "./env.js";
import { route } from "./router.js";
import { sweepRetiredBots } from "./scheduled.js";

// The Durable Object classes, exported from the entry module for the runtime.
export { BotChat, BotInbox } from "./objects.js";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, { defer: (work) => ctx.waitUntil(work) });
  },

  // The Cron Trigger (wrangler.template.jsonc, every ten minutes): finishes
  // erasing deleted bots (HD-9).
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await sweepRetiredBots(env);
  },
} satisfies ExportedHandler<Env>;
