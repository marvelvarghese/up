/// <reference types="@cloudflare/workers-types" />
/**
 * The edge's bots routes (up-bots BT-2): every /v1/bots path goes to the bots
 * worker with the actor the edge resolved, never the headers a caller sent.
 */
import { isBotsRoute } from "../../../apps/api-edge/src/bots-facade";

describe("bots routes at the edge", () => {
  it("claims /v1/bots and everything under it, and nothing else", () => {
    for (const path of ["/v1/bots", "/v1/bots/search", "/v1/bots/by-username/weatherbot", "/v1/bots/bot_0123/photo"]) {
      expect([path, isBotsRoute(path)]).toEqual([path, true]);
    }
    for (const path of ["/v1/botsx", "/v1/organizations/org_1/bots", "/bot123:abc/getMe", "/v1/auth/session"]) {
      expect([path, isBotsRoute(path)]).toEqual([path, false]);
    }
  });
});
