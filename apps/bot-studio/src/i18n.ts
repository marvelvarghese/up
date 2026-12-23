/**
 * Bot Studio's words (up-reach RC-1, RC-2): the same arrangement as the
 * messenger's `lib/i18n`, with its own catalogues. The language is the
 * device's: Studio has no settings page to choose one in.
 */
import { formatMessage, isRightToLeft, pickLanguage, type MessageValues } from "@saas/contracts/i18n";
import ar from "./catalogues/ar.json";
import es from "./catalogues/es.json";
import hi from "./catalogues/hi.json";
import ml from "./catalogues/ml.json";
import en from "./catalogues/en.json";

export type MessageKey = keyof typeof en;
export type Language = "ar" | "en" | "es" | "hi" | "ml";

const CATALOGUES: Record<Language, Partial<Record<MessageKey, string>>> = { ar, en, es, hi, ml };
const current: Language = pickLanguage(Object.keys(CATALOGUES) as Language[], typeof navigator === "undefined" ? [] : (navigator.languages ?? []), "en");

/** The page's `lang` and direction, before anything is drawn. */
export function setPageLanguage(): void {
  document.documentElement.lang = current;
  document.documentElement.dir = isRightToLeft(current) ? "rtl" : "ltr";
}

export function language(): Language {
  return current;
}

/** The locale for `Intl`: how dates and numbers are written. */
export function locale(): string {
  return navigator.languages?.find((tag) => tag.toLowerCase().split("-")[0] === current) ?? current;
}

/** A key's sentence as the catalogue has it, not yet worded (`rich.tsx`). */
export function sentence(key: MessageKey): string {
  return CATALOGUES[current][key] ?? en[key];
}

/** The sentence for a key, in the current language. */
export function t(key: MessageKey, values?: MessageValues): string {
  const own = CATALOGUES[current][key];
  return own === undefined ? formatMessage("en", en[key], values) : formatMessage(current, own, values);
}
