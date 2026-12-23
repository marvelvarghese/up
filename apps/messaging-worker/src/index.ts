import type { Env } from "./env.js";
import { route } from "./router.js";
import { sweepAttachmentBackfill, sweepExpiredStatus, sweepRemovedMembers, sweepRetention } from "./scheduled.js";

// The Mailbox Durable Object class (one per device). It must be exported from
// the Worker's entry module for the runtime to instantiate it behind the
// `MAILBOX` binding.
export { Mailbox } from "./mailbox.js";

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },

  // The Cron Trigger (wrangler.template.jsonc, every ten minutes): deletes
  // Status items more than 24 hours old.
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await sweepExpiredStatus(env);
    await sweepRetention(env);
    await sweepRemovedMembers(env);
    await sweepAttachmentBackfill(env);
  },
} satisfies ExportedHandler<Env>;
