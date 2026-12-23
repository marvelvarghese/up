/**
 * What a bot chat shows that is not a message (up-bots BT-9): "typing…", and
 * the bot's answer to a button press. They arrive with the chat's poll as
 * signals; this turns one poll's answer into what the screen should do.
 */

import type { BotChatMessagesResponse } from "@saas/contracts/bots";

export interface BotAnswer {
  id: number;
  text: string;
}

export interface BotSignalEffect {
  /**
   * When "typing…" should stop showing (epoch ms); `null`: stop now (the
   * bot's message arrived); `undefined`: leave it as it is.
   */
  typingUntil?: number | null;
  /** Brief notices, oldest first. */
  notices: BotAnswer[];
  /** Answers the bot asked to show as a dialog. */
  alerts: BotAnswer[];
  /** The cursor for the next poll's `signal`; null if the server sent none (an older server). */
  cursor: number | null;
}

/** How long a typing signal may show at most, whatever the server said. */
export const TYPING_MAX_MS = 6000;
/** How long a brief notice stays. */
export const NOTICE_MS = 4000;

export function botSignalEffect(page: Pick<BotChatMessagesResponse, "messages" | "signal" | "signals">, now: number): BotSignalEffect {
  const effect: BotSignalEffect = { notices: [], alerts: [], cursor: typeof page.signal === "number" ? page.signal : null };
  // The bot's message has arrived: it is no longer typing, unless it says so again below.
  if (page.messages.some((m) => m.from === "bot" && !m.deleted)) effect.typingUntil = null;
  for (const signal of page.signals ?? []) {
    if (signal.kind === "typing") {
      const remaining = Math.min(Math.max(signal.remainingMs, 0), TYPING_MAX_MS);
      if (remaining > 0 && effect.typingUntil !== null) effect.typingUntil = now + remaining;
    } else if (signal.text) {
      (signal.alert ? effect.alerts : effect.notices).push({ id: signal.id, text: signal.text });
    }
  }
  return effect;
}
