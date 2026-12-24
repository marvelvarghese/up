/**
 * How Up looks on this device (up-reach RC-5): the size of its text and what
 * is behind a chat. Kept in this browser's storage and nowhere else: the
 * server is never told, and another device has its own.
 *
 * Text size. By default nothing is set, and the app's text follows the
 * system's (or the browser's) own text-size setting, because every font size
 * is in rem. A choice here multiplies that: it is a percentage on the root
 * font size, so it still moves with the system's setting.
 *
 * Chat background. One choice for the light theme and one for the dark,
 * from a short list of plain colours that keep the text on them readable
 * (measured in the tests).
 */
import { t } from "../i18n";

export const TEXT_SIZES = [
  { id: "small", get label() { return t("appearance.small"); }, percent: 90 },
  { id: "default", get label() { return t("appearance.default"); }, percent: 100 },
  { id: "large", get label() { return t("appearance.large"); }, percent: 115 },
  { id: "larger", get label() { return t("appearance.larger"); }, percent: 130 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]["id"];

/** A background: its id, its name, and its colour as the HSL triple the theme's tokens use. */
export interface ChatBackground {
  id: string;
  label: string;
  hsl: string;
}

/** The first of each list is the theme's own (`--up-thread` in globals.css). */
export const CHAT_BACKGROUNDS = {
  light: [
    { id: "default", get label() { return t("appearance.mist"); }, hsl: "170 15% 94%" },
    { id: "plain", get label() { return t("appearance.white"); }, hsl: "0 0% 100%" },
    { id: "sand", get label() { return t("appearance.sand"); }, hsl: "40 45% 93%" },
    { id: "sky", get label() { return t("appearance.sky"); }, hsl: "205 50% 94%" },
    { id: "rose", get label() { return t("appearance.rose"); }, hsl: "345 50% 95%" },
    { id: "sage", get label() { return t("appearance.sage"); }, hsl: "110 22% 92%" },
  ],
  dark: [
    { id: "default", get label() { return t("appearance.deep"); }, hsl: "195 18% 5%" },
    { id: "plain", get label() { return t("appearance.black"); }, hsl: "0 0% 0%" },
    { id: "ink", get label() { return t("appearance.ink"); }, hsl: "225 30% 8%" },
    { id: "forest", get label() { return t("appearance.forest"); }, hsl: "150 25% 7%" },
    { id: "plum", get label() { return t("appearance.plum"); }, hsl: "290 20% 8%" },
    { id: "ember", get label() { return t("appearance.ember"); }, hsl: "20 25% 7%" },
  ],
} as const satisfies Record<"light" | "dark", readonly ChatBackground[]>;

export interface Appearance {
  textSize: TextSize;
  background: { light: string; dark: string };
}

export const DEFAULT_APPEARANCE: Appearance = { textSize: "default", background: { light: "default", dark: "default" } };
export const APPEARANCE_KEY = "up.appearance.v1";
const CHANGED = "up:appearance";

/** What was stored, with anything unknown replaced by the default: an old or edited value cannot break the page. */
export function parseAppearance(raw: string | null | undefined): Appearance {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const background = record.background && typeof record.background === "object" ? (record.background as Record<string, unknown>) : {};
  const known = (theme: "light" | "dark", id: unknown) =>
    typeof id === "string" && CHAT_BACKGROUNDS[theme].some((option) => option.id === id) ? id : "default";
  return {
    textSize: TEXT_SIZES.some((size) => size.id === record.textSize) ? (record.textSize as TextSize) : "default",
    background: { light: known("light", background.light), dark: known("dark", background.dark) },
  };
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function store(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readAppearance(from: Store | null = store()): Appearance {
  try {
    return parseAppearance(from?.getItem(APPEARANCE_KEY));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

/** Keep a choice, apply it to this page, and tell the rest of the page. Storage that refuses still applies it for now. */
export function saveAppearance(next: Appearance, to: Store | null = store()): void {
  const clean = parseAppearance(JSON.stringify(next));
  try {
    if (JSON.stringify(clean) === JSON.stringify(DEFAULT_APPEARANCE)) to?.removeItem(APPEARANCE_KEY);
    else to?.setItem(APPEARANCE_KEY, JSON.stringify(clean));
  } catch {
    /* private mode, or full: the choice lasts for this page */
  }
  if (typeof document !== "undefined") applyAppearance(clean, document.documentElement);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHANGED, { detail: clean }));
}

/**
 * Put a choice on the root element as data attributes; globals.css does the
 * rest. The defaults are the absence of the attribute, so a page that never
 * runs this looks as it always did.
 */
export function applyAppearance(appearance: Appearance, root: Pick<HTMLElement, "setAttribute" | "removeAttribute">): void {
  const set = (name: string, value: string) => (value === "default" ? root.removeAttribute(name) : root.setAttribute(name, value));
  set("data-up-text", appearance.textSize);
  set("data-up-bg-light", appearance.background.light);
  set("data-up-bg-dark", appearance.background.dark);
}

/** Call `listener` when the choice changes, here or in another tab. Returns the unsubscribe. */
export function onAppearanceChange(listener: (appearance: Appearance) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const here = (event: Event) => listener((event as CustomEvent<Appearance>).detail);
  const elsewhere = (event: StorageEvent) => {
    if (event.key === APPEARANCE_KEY || event.key === null) listener(parseAppearance(event.newValue));
  };
  window.addEventListener(CHANGED, here);
  window.addEventListener("storage", elsewhere);
  return () => {
    window.removeEventListener(CHANGED, here);
    window.removeEventListener("storage", elsewhere);
  };
}

/** The CSS for the choices, generated from the lists above so the two cannot drift (see globals.css for where it goes). */
export function appearanceCss(): string {
  const sizes = TEXT_SIZES.filter((size) => size.id !== "default").map((size) => `html[data-up-text="${size.id}"]{font-size:${size.percent}%}`);
  const light = CHAT_BACKGROUNDS.light.filter((option) => option.id !== "default").map((option) => `html:not(.dark)[data-up-bg-light="${option.id}"]{--up-thread:${option.hsl}}`);
  const dark = CHAT_BACKGROUNDS.dark.filter((option) => option.id !== "default").map((option) => `html.dark[data-up-bg-dark="${option.id}"]{--up-thread:${option.hsl}}`);
  return [...sizes, ...light, ...dark].join("\n");
}
