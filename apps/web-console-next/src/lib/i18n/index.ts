/**
 * Up's words (up-reach RC-1, RC-2). Every sentence a person reads is in
 * `catalogues/`, by a key named for where it is shown, and is worded here in
 * the language the app is in. Nothing is fetched: the catalogues are part of
 * the app.
 *
 * `t` can be called anywhere, in a component or out of one. It answers in the
 * current language, so call it where the sentence is drawn: a sentence kept
 * in a module constant would stay in the language the module was loaded in
 * (use a getter there).
 *
 * The language follows the device unless one is chosen in Settings →
 * Language. The choice is kept in this browser and never sent.
 */
import { formatMessage, formatNumber, isRightToLeft, pickLanguage, type MessageValues } from "@saas/contracts/i18n";
import ar from "./catalogues/ar.json";
import en from "./catalogues/en.json";
import es from "./catalogues/es.json";
import hi from "./catalogues/hi.json";
import ml from "./catalogues/ml.json";

export type MessageKey = keyof typeof en;

/** The languages there are, each named in itself: a person looks for their own. */
export const LANGUAGES = [
  { id: "en", name: "English" },
  { id: "hi", name: "हिन्दी" },
  { id: "ml", name: "മലയാളം" },
  { id: "es", name: "Español" },
  { id: "ar", name: "العربية" },
] as const;

export type Language = (typeof LANGUAGES)[number]["id"];

const IDS: readonly Language[] = LANGUAGES.map(({ id }) => id);
const CATALOGUES: Record<Language, Partial<Record<MessageKey, string>>> = { ar, en, es, hi, ml };
const CHOICE_KEY = "up.language";

/** The server and the first render in a browser are in English, so the two agree; `startLanguage` changes it after. */
let current: Language = "en";
const listeners = new Set<() => void>();

export function language(): Language {
  return current;
}

export function subscribeToLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What was chosen in Settings; null follows the device. */
export function languageChoice(): Language | null {
  try {
    const kept = window.localStorage.getItem(CHOICE_KEY);
    return IDS.find((id) => id === kept) ?? null;
  } catch {
    return null;
  }
}

export function deviceLanguage(): Language {
  return pickLanguage(IDS, typeof navigator === "undefined" ? [] : (navigator.languages ?? []), "en");
}

/** Put the app in the language chosen, or the device's: its words, and the page's `lang` and direction. */
export function applyLanguage(): void {
  const next = languageChoice() ?? deviceLanguage();
  document.documentElement.lang = next;
  document.documentElement.dir = isRightToLeft(next) ? "rtl" : "ltr";
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function chooseLanguage(choice: Language | null): void {
  try {
    if (choice) window.localStorage.setItem(CHOICE_KEY, choice);
    else window.localStorage.removeItem(CHOICE_KEY);
  } catch {
    // Storage is off: the choice cannot be kept, and the app stays as it was.
  }
  applyLanguage();
}

/** Start in the right language and follow a choice made in another tab, or a change of the device's. */
export function startLanguage(): () => void {
  applyLanguage();
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CHOICE_KEY) applyLanguage();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("languagechange", applyLanguage);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("languagechange", applyLanguage);
  };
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

/** Whether the app is laid out from right to left. */
export function rightToLeft(): boolean {
  return isRightToLeft(current);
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
