/**
 * Bot Studio (up-bots BT-5): it finds its environment, its API and the
 * messenger from its own host, and nowhere else.
 */
import { environmentOf } from "../../../apps/bot-studio/src/where";

describe("Bot Studio's environment", () => {
  it("reads the environment and account from up-bot-studio-<env>.<account>.workers.dev", () => {
    expect(environmentOf("up-bot-studio-prod.cookpool.workers.dev")).toEqual({
      env: "prod",
      api: "https://up-api-edge-prod.cookpool.workers.dev",
      console: "https://up-web-console-next-prod.cookpool.workers.dev",
    });
    expect(environmentOf("up-bot-studio-stage.cookpool.workers.dev").api).toBe("https://up-api-edge-stage.cookpool.workers.dev");
  });

  it("uses stage anywhere else (local development), never a name it was handed", () => {
    expect(environmentOf("localhost:5174").api).toBe("https://up-api-edge-stage.cookpool.workers.dev");
    expect(environmentOf("up-bot-studio-prod.evil.example").env).toBe("stage");
    expect(environmentOf("up-bot-studio-qa.cookpool.workers.dev").env).toBe("stage");
  });
});
