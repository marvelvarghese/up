/**
 * up-bots BT-9: what one poll's answer makes a bot chat show: "typing…" until
 * the bot's message arrives or its time passes, and the bot's answer to a
 * button press as a brief notice or a dialog.
 */
import type { BotChatMessage } from "@saas/contracts/bots";
import { TYPING_MAX_MS, botSignalEffect } from "@web-console-next/lib/up/bot-signals";

const NOW = 1_800_000_000_000;
const message = (id: number, from: "user" | "bot", extra: Partial<BotChatMessage> = {}): BotChatMessage => ({
  id,
  from,
  text: "hi",
  createdAt: new Date(NOW).toISOString(),
  ...extra,
});

describe("BT-9: bot chat signals", () => {
  it("typing shows for as long as the server says, at most a little over five seconds", () => {
    expect(botSignalEffect({ messages: [], signal: 1, signals: [{ id: 1, kind: "typing", remainingMs: 5000 }] }, NOW)).toEqual({
      typingUntil: NOW + 5000,
      notices: [],
      alerts: [],
      cursor: 1,
    });
    // A server that claimed longer is not believed.
    expect(botSignalEffect({ messages: [], signal: 2, signals: [{ id: 2, kind: "typing", remainingMs: 600_000 }] }, NOW).typingUntil).toBe(NOW + TYPING_MAX_MS);
    // Already over: nothing to show, and nothing changed.
    expect(botSignalEffect({ messages: [], signal: 3, signals: [{ id: 3, kind: "typing", remainingMs: 0 }] }, NOW).typingUntil).toBeUndefined();
  });

  it("the bot's message ends typing; the person's own message, or a deleted one, does not", () => {
    expect(botSignalEffect({ messages: [message(2, "bot")], signal: 1, signals: [] }, NOW).typingUntil).toBeNull();
    expect(botSignalEffect({ messages: [message(2, "user")], signal: 1, signals: [] }, NOW).typingUntil).toBeUndefined();
    expect(botSignalEffect({ messages: [message(2, "bot", { deleted: true })], signal: 1, signals: [] }, NOW).typingUntil).toBeUndefined();
    // The message and a typing signal in one answer: the message has arrived, so no typing.
    expect(
      botSignalEffect({ messages: [message(2, "bot")], signal: 1, signals: [{ id: 1, kind: "typing", remainingMs: 4000 }] }, NOW).typingUntil,
    ).toBeNull();
  });

  it("an answer to a press is a notice, or an alert when the bot asked for one; an empty one is nothing", () => {
    const effect = botSignalEffect(
      {
        messages: [],
        signal: 9,
        signals: [
          { id: 7, kind: "answer", text: "Saved", alert: false },
          { id: 8, kind: "answer", text: "No trains today.", alert: true },
          { id: 9, kind: "answer", text: "", alert: false },
        ],
      },
      NOW,
    );
    expect(effect.notices).toEqual([{ id: 7, text: "Saved" }]);
    expect(effect.alerts).toEqual([{ id: 8, text: "No trains today." }]);
    expect(effect.cursor).toBe(9);
    expect(effect.typingUntil).toBeUndefined();
  });

  it("an older server that sends no signals changes nothing", () => {
    expect(botSignalEffect({ messages: [message(1, "user")] }, NOW)).toEqual({ notices: [], alerts: [], cursor: null });
  });
});
