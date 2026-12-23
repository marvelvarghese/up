/**
 * Up's words (up-reach RC-1). Every sentence a person reads is in
 * `catalogues/`, by a key named for where it is shown, and is worded here in
 * the language the app is in. Nothing is fetched: the catalogues are part of
 * the app.
 *
 * `t` can be called anywhere, in a component or out of one. It answers in the
 * current language, so call it where the sentence is drawn: a sentence kept
 * in a module constant would stay in the language the module was loaded in
 * (use a getter there).
 */
import { formatMessage, formatNumber, type MessageValues } from "@saas/contracts/i18n";
import en from "./catalogues/en.json";

export type MessageKey = keyof typeof en;
export type Language = "en";

const CATALOGUES: Record<Language, Partial<Record<MessageKey, string>>> = { en };

/** The server and the first render in a browser are in English, so the two agree; `Localized` changes it after. */
let current: Language = "en";

export function language(): Language {
  return current;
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

/**
 * The locale for `Intl`: how dates, times and numbers are written. The
 * device's own form of the app's language where it has one (British dates on
 * a British device), else the language alone.
 */
export function locale(): string {
  const device = typeof navigator === "undefined" ? [] : (navigator.languages ?? []);
  return device.find((tag) => tag.toLowerCase().split("-")[0] === current) ?? current;
}

export function number(value: number): string {
  return formatNumber(locale(), value);
}
