import type { Env } from "./env.js";
import { route } from "./router.js";

// The Mailbox Durable Object class (one per device). It must be exported from
// the Worker's entry module for the runtime to instantiate it behind the
// `MAILBOX` binding.
export { Mailbox } from "./mailbox.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
} satisfies ExportedHandler<Env>;
