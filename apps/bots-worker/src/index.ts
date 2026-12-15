import type { Env } from "./env.js";
import { route } from "./router.js";

// The Durable Object classes, exported from the entry module for the runtime.
export { BotChat, BotInbox } from "./objects.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
} satisfies ExportedHandler<Env>;
