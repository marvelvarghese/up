import * as React from "react";
import { formatMessage, splitMarkup, type MessageValues } from "@saas/contracts/i18n";
import { language, sentence, type MessageKey } from "./index";

/**
 * A sentence with marked-up words in it, as `<b>…</b>` in the catalogue: the
 * sentence stays whole, so a translation can put the marked words where its
 * language wants them. `tags` says how each is drawn.
 */
export function rich(key: MessageKey, tags: Record<string, (words: string) => React.ReactNode>, values?: MessageValues): React.ReactNode[] {
  return splitMarkup(sentence(key)).map(({ tag, text }, index) => {
    const words = formatMessage(language(), text, values);
    const draw = tag === null ? undefined : tags[tag];
    return <React.Fragment key={index}>{draw ? draw(words) : words}</React.Fragment>;
  });
}
