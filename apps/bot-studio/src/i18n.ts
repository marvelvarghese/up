/**
 * Bot Studio's words (up-reach RC-1): the same arrangement as the messenger's
 * `lib/i18n`, with its own catalogue.
 */
import { formatMessage, type MessageValues } from "@saas/contracts/i18n";
import en from "./catalogues/en.json";

export type MessageKey = keyof typeof en;
export type Language = "en";

const CATALOGUES: Record<Language, Partial<Record<MessageKey, string>>> = { en };
const current: Language = "en";

export function language(): Language {
  return current;
}

/** The locale for `Intl`: how dates and numbers are written. */
export function locale(): string {
  return current;
}

/** A key's sentence as the catalogue has it, not yet worded (`rich.tsx`). */
export function sentence(key: MessageKey): string {
  return CATALOGUES[current][key] ?? en[key];
}

/** The sentence for a key, in the current language. */
export function t(key: MessageKey, values?: MessageValues): string {
  return formatMessage(current, sentence(key), values);
}
