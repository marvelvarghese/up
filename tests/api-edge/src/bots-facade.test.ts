/// <reference types="@cloudflare/workers-types" />
/**
 * The edge's bots routes (up-bots BT-2): every /v1/bots path goes to the bots
 * worker with the actor the edge resolved, never the headers a caller sent.
 */
import { isBotApiRoute, isBotsRoute } from "../../../apps/api-edge/src/bots-facade";

describe("bots routes at the edge", () => {
  it("claims /v1/bots and everything under it, and nothing else", () => {
    for (const path of ["/v1/bots", "/v1/bots/search", "/v1/bots/by-username/weatherbot", "/v1/bots/bot_0123/photo"]) {
      expect([path, isBotsRoute(path)]).toEqual([path, true]);
    }
    for (const path of ["/v1/botsx", "/v1/organizations/org_1/bots", "/bot123:abc/getMe", "/v1/auth/session"]) {
      expect([path, isBotsRoute(path)]).toEqual([path, false]);
    }
  });


  it("claims the Bot API's /bot<token>/<method> addresses, and nothing shaped otherwise (BT-4)", () => {
    const token = `123456789:${"A".repeat(35)}`;
    expect(isBotApiRoute(`/bot${token}/getMe`)).toBe(true);
    expect(isBotApiRoute(`/bot${token}/sendMessage`)).toBe(true);
    for (const path of [`/bot${token}`, `/bot${token}/get-me`, `/bot123:short/getMe`, `/v1/bot${token}/getMe`, `/bot${token}/getMe/x`]) {
      expect([path, isBotApiRoute(path)]).toEqual([path, false]);
    }
    expect(isBotsRoute(`/bot${token}/getMe`)).toBe(false);
  });
});

import { isAllowedOrigin } from "../../../apps/api-edge/src/cors";

describe("Bot Studio's origin (BT-5)", () => {
  it("is allowed by the edge of its own environment only", () => {
    const studio = (env: string) => `https://up-bot-studio-${env}.cookpool.workers.dev`;
    expect(isAllowedOrigin(studio("stage"), { ENVIRONMENT: "stage" } as never)).toBe(true);
    expect(isAllowedOrigin(studio("prod"), { ENVIRONMENT: "prod" } as never)).toBe(true);
    expect(isAllowedOrigin(studio("stage"), { ENVIRONMENT: "prod" } as never)).toBe(false);
    expect(isAllowedOrigin("https://up-bot-studio-stage.evil.workers.dev", { ENVIRONMENT: "stage" } as never)).toBe(false);
  });
});
