/**
 * The emoji picker's rules (up-media MD-8): the full Unicode set by
 * category, search by name, skin tones, and the ones used lately. Pure; the
 * data is a generated module (emoji-data.ts) that the picker loads when it
 * first opens, so it costs the first paint nothing and asks no one.
 */
import { t } from "../../i18n";

export interface Emoji {
  /** As typed with no skin tone. */
  char: string;
  /** Unicode's name: "waving hand". */
  name: string;
  /** Can take a skin tone. */
  tone: boolean;
  /** Its five toned forms, when the rule in `applyTone` does not make them. */
  tones?: readonly string[];
}

export interface EmojiCategory {
  id: string;
  emoji: Emoji[];
}

export const CATEGORY_LABELS: Record<string, { label: string; icon: string }> = {
  smileys: { get label() { return t("emoji.smileysAndEmotion"); }, icon: "😀" },
  people: { get label() { return t("emoji.peopleAndBody"); }, icon: "👋" },
  nature: { get label() { return t("emoji.animalsAndNature"); }, icon: "🐻" },
  food: { get label() { return t("emoji.foodAndDrink"); }, icon: "🍔" },
  travel: { get label() { return t("emoji.travelAndPlaces"); }, icon: "🚗" },
  activities: { get label() { return t("emoji.activities"); }, icon: "⚽" },
  objects: { get label() { return t("emoji.objects"); }, icon: "💡" },
  symbols: { get label() { return t("emoji.symbols"); }, icon: "❤️" },
  flags: { get label() { return t("emoji.flags"); }, icon: "🏳️" },
};

/** Turn the generated lines into categories. */
export function parseEmojiGroups(groups: readonly { id: string; lines: string }[]): EmojiCategory[] {
  return groups.map((group) => ({
    id: group.id,
    emoji: group.lines.split("\n").map((line) => {
      const [char = "", name = "", tone] = line.split("\t");
      if (!tone) return { char, name, tone: false };
      return tone === "1" ? { char, name, tone: true } : { char, name, tone: true, tones: tone.split(",") };
    }),
  }));
}

/** 0 is the default (yellow); 1 to 5 are light to dark. */
export type SkinTone = 0 | 1 | 2 | 3 | 4 | 5;
export const SKIN_TONES: readonly SkinTone[] = [0, 1, 2, 3, 4, 5];
export const SKIN_TONE_LABELS = ["Default", "Light", "Medium-light", "Medium", "Medium-dark", "Dark"] as const;
const MODIFIERS = ["", "\u{1f3fb}", "\u{1f3fc}", "\u{1f3fd}", "\u{1f3fe}", "\u{1f3ff}"];

/**
 * The emoji in a skin tone. The modifier goes after the first code point,
 * in place of a variation selector there (☝️ is U+261D U+FE0F; ☝🏽 is U+261D
 * U+1F3FD). The generator checked this against every toned emoji Unicode
 * lists, and wrote out in full the few it does not fit.
 */
export function applyTone(emoji: Emoji, tone: SkinTone): string {
  if (!emoji.tone || tone === 0) return emoji.char;
  if (emoji.tones) return emoji.tones[tone - 1] ?? emoji.char;
  const points = [...emoji.char];
  const rest = points[1] === "\ufe0f" ? points.slice(2) : points.slice(1);
  return `${points[0] ?? ""}${MODIFIERS[tone]}${rest.join("")}`;
}

/** Words people type that are not in an emoji's Unicode name. */
const ALSO: Record<string, string> = {
  "😂": "lol laugh haha funny",
  "🤣": "lol rofl laugh haha",
  "😊": "happy blush",
  "😍": "love",
  "😭": "cry sob sad",
  "😢": "sad cry",
  "😡": "angry mad",
  "👍": "like yes ok good",
  "👎": "dislike no bad",
  "🙏": "please thanks thank you pray",
  "👏": "applause bravo",
  "❤️": "love heart",
  "🔥": "lit hot",
  "🎉": "party celebrate congratulations tada",
  "✅": "done yes tick ok",
  "❌": "no wrong cross",
  "💯": "hundred perfect",
  "👀": "look see",
  "🤔": "hmm think",
  "🙌": "hooray yay",
  "💪": "strong muscle",
  "☕": "coffee tea",
  "🍕": "pizza",
  "⚽": "football soccer",
  "🚗": "car",
  "✨": "sparkle shiny",
  "😴": "sleep tired",
  "🥳": "party celebrate birthday",
  "👋": "hello hi bye wave",
};

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").trim();

/**
 * Emoji whose name (or a common word for them) has every word typed, each as
 * the start of a word: "thu up" finds "thumbs up". A name that IS the query
 * comes first, then names that start with it, shortest first, then the rest
 * in the set's own order.
 */
export function searchEmoji(categories: readonly EmojiCategory[], query: string, limit = 120): Emoji[] {
  const typed = fold(query);
  const words = typed.split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const starts: { emoji: Emoji; name: string }[] = [];
  const rest: Emoji[] = [];
  for (const category of categories) {
    for (const emoji of category.emoji) {
      const name = fold(emoji.name);
      const haystack = ` ${name} ${ALSO[emoji.char] ?? ""}`;
      if (!words.every((word) => haystack.includes(` ${word}`))) continue;
      if (name.startsWith(typed)) starts.push({ emoji, name });
      else rest.push(emoji);
    }
  }
  starts.sort((a, b) => a.name.length - b.name.length);
  return [...starts.map((found) => found.emoji), ...rest].slice(0, limit);
}

/** Look an emoji up by what was sent (toned or not), for the recent list. */
export function findEmoji(categories: readonly EmojiCategory[], char: string): Emoji | undefined {
  const plain = char.replace(/[\u{1f3fb}-\u{1f3ff}]/gu, "");
  for (const category of categories) {
    for (const emoji of category.emoji) {
      if (emoji.char === char || emoji.char === plain || emoji.char === `${plain}\ufe0f`) return emoji;
      if (emoji.tones?.includes(char)) return emoji;
    }
  }
  return undefined;
}

/** What the picker shows before a member has used any: the old picker's grid, most used first. */
export const DEFAULT_RECENT: readonly string[] = [
  "😀", "😂", "🥲", "😊", "😍", "😘", "😎", "🤔", "😅", "😢", "😭", "😡",
  "👍", "👎", "👏", "🙏", "💪", "👋", "🤝", "🙌", "❤️", "🔥", "🎉", "✅",
  "😴", "🤯", "🥳", "😬", "🙈", "👀", "💯", "✨", "☕", "🍕", "⚽", "🚗",
];
export const RECENT_MAX = 32;

/** The six a reaction is one tap from. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

type Store = Pick<Storage, "getItem" | "setItem">;
const RECENT_KEY = "up.emoji.recent";
const TONE_KEY = "up.emoji.tone";

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** The member's recent emoji, most recent first, topped up with the defaults. */
export function readRecentEmoji(storage: Store | undefined = safeStorage()): string[] {
  let used: string[] = [];
  try {
    const stored = JSON.parse(storage?.getItem(RECENT_KEY) ?? "[]") as unknown;
    if (Array.isArray(stored)) used = stored.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 16);
  } catch {
    used = [];
  }
  const out = [...new Set([...used, ...DEFAULT_RECENT])];
  return out.slice(0, Math.max(DEFAULT_RECENT.length, Math.min(RECENT_MAX, used.length)));
}

export function rememberEmoji(char: string, storage: Store | undefined = safeStorage()): void {
  try {
    const stored = JSON.parse(storage?.getItem(RECENT_KEY) ?? "[]") as unknown;
    const used = Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
    storage?.setItem(RECENT_KEY, JSON.stringify([char, ...used.filter((item) => item !== char)].slice(0, RECENT_MAX)));
  } catch {
    /* not remembered */
  }
}

export function readSkinTone(storage: Store | undefined = safeStorage()): SkinTone {
  try {
    const value = Number(storage?.getItem(TONE_KEY));
    return (SKIN_TONES as readonly number[]).includes(value) ? (value as SkinTone) : 0;
  } catch {
    return 0;
  }
}

export function writeSkinTone(tone: SkinTone, storage: Store | undefined = safeStorage()): void {
  try {
    storage?.setItem(TONE_KEY, String(tone));
  } catch {
    /* not remembered */
  }
}
