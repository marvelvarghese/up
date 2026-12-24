import { EMOJI_GROUPS, EMOJI_VERSION } from "@web-console-next/lib/up/media/emoji-data";
import {
  CATEGORY_LABELS,
  DEFAULT_RECENT,
  QUICK_REACTIONS,
  RECENT_MAX,
  applyTone,
  findEmoji,
  parseEmojiGroups,
  readRecentEmoji,
  readSkinTone,
  rememberEmoji,
  searchEmoji,
  writeSkinTone,
} from "@web-console-next/lib/up/media/emoji";
import { MAX_REACTION_EMOJI_LENGTH, decodePayload, encodePayload, type WirePayload } from "@web-console-next/lib/up/wire";

// up-media MD-8: the whole emoji set, generated from Unicode's own list, with
// search, skin tones and recents. The picker's screen is in
// e2e/media-emoji.spec.ts.

const categories = parseEmojiGroups(EMOJI_GROUPS);
const all = categories.flatMap((category) => category.emoji);
const byName = (name: string) => all.find((emoji) => emoji.name === name)!;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (text: string) => [...segmenter.segment(text)].length;

describe("MD-8 the emoji set", () => {
  it("is the full set, by Unicode's nine categories, each with a label and an icon", () => {
    expect(EMOJI_VERSION).toBe("16.0");
    expect(categories.map((category) => category.id)).toEqual(["smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags"]);
    expect(all.length).toBeGreaterThan(1850);
    for (const category of categories) {
      expect(category.emoji.length).toBeGreaterThan(50);
      expect(CATEGORY_LABELS[category.id]?.label).toBeTruthy();
    }
    expect(categories.find((category) => category.id === "flags")!.emoji.length).toBeGreaterThan(250);
    // Newer ones are there too.
    for (const name of ["face with bags under eyes", "fingerprint", "phoenix", "melting face", "flag: Sark"]) expect(byName(name)).toBeDefined();
  });

  it("has each emoji once, named, and as one thing on screen", () => {
    expect(new Set(all.map((emoji) => emoji.char)).size).toBe(all.length);
    for (const emoji of all) {
      expect(emoji.name).toMatch(/\S/);
      expect([emoji.char, graphemes(emoji.char)]).toEqual([emoji.char, 1]);
      // No skin tone in the base list: tones are made, not listed.
      expect(/[\u{1f3fb}-\u{1f3ff}]/u.test(emoji.char)).toBe(false);
    }
  });

  it("every emoji, in every skin tone, fits in a reaction", () => {
    let longest = 0;
    for (const emoji of all) {
      for (const tone of [0, 1, 2, 3, 4, 5] as const) longest = Math.max(longest, applyTone(emoji, tone).length);
    }
    expect(longest).toBeLessThanOrEqual(MAX_REACTION_EMOJI_LENGTH);
    const reaction = { v: 1, kind: "reaction", id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z", targetId: "fedcba9876543210fedcba9876543210" };
    for (const emoji of [applyTone(byName("kiss: man, man"), 5), "🏴󠁧󠁢󠁷󠁬󠁳󠁿", applyTone(byName("family: man, woman, girl, boy"), 0)]) {
      const payload = { ...reaction, emoji } as unknown as WirePayload;
      expect(decodePayload(encodePayload(payload))).toEqual(payload);
    }
  });
});

describe("MD-8 skin tones", () => {
  it("are made by putting the modifier after the first code point, in place of a variation selector", () => {
    expect(applyTone(byName("waving hand"), 0)).toBe("👋");
    expect(applyTone(byName("waving hand"), 1)).toBe("👋🏻");
    expect(applyTone(byName("waving hand"), 5)).toBe("👋🏿");
    expect(applyTone(byName("index pointing up"), 3)).toBe("☝🏽");
    expect(applyTone(byName("woman: red hair"), 2)).toBe("👩🏼‍🦰");
    expect(applyTone(byName("man running"), 4)).toBe("🏃🏾‍♂️");
    // Something with no skin leaves the tone alone.
    expect(byName("grinning face").tone).toBe(false);
    expect(applyTone(byName("grinning face"), 4)).toBe("😀");
    expect(applyTone(byName("red heart"), 2)).toBe("❤️");
  });

  it("uses the written-out forms for the few the rule does not fit, and each toned form is one thing on screen", () => {
    const handshake = byName("handshake");
    expect(handshake.tone).toBe(true);
    expect(applyTone(handshake, 3)).toBe("🤝🏽");
    const written = all.filter((emoji) => emoji.tones);
    expect(written.length).toBeGreaterThan(0);
    expect(written.length).toBeLessThan(20);
    const toned = all.filter((emoji) => emoji.tone);
    expect(toned.length).toBeGreaterThan(300);
    for (const emoji of toned) {
      for (const tone of [1, 2, 3, 4, 5] as const) {
        const made = applyTone(emoji, tone);
        expect(made).not.toBe(emoji.char);
        expect([made, graphemes(made)]).toEqual([made, 1]);
      }
    }
  });

  it("the chosen tone is remembered, and nonsense in storage is the default", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(readSkinTone(storage)).toBe(0);
    writeSkinTone(4, storage);
    expect(readSkinTone(storage)).toBe(4);
    kept.set("up.emoji.tone", "9");
    expect(readSkinTone(storage)).toBe(0);
  });
});

describe("MD-8 search and recents", () => {
  const names = (query: string, limit?: number) => searchEmoji(categories, query, limit).map((emoji) => emoji.char);

  it("finds by the start of each word of the name, in any order, whatever the case or accents", () => {
    expect(names("thumbs up")[0]).toBe("👍");
    expect(names("thu up")).toContain("👍");
    expect(names("UP thumbs")).toContain("👍");
    expect(names("heart").slice(0, 60)).toEqual(expect.arrayContaining(["❤️", "💔", "💜"]));
    expect(names("pinata")).toEqual(["🪅"]);
    expect(names("flag jap")).toContain("🇯🇵");
    expect(names("côte")).toContain("🇨🇮");
    // The name that is the query first, then names that start with it, shortest first, then the rest.
    expect(names("cat").slice(0, 2)).toEqual(["🐈", "🐱"]);
    expect(names("cat")).toContain("😺");
    expect(names("cat").indexOf("😹")).toBeLessThan(names("cat").indexOf("😺"));
    // The middle of a word is not a match.
    expect(names("umbs")).toEqual([]);
  });

  it("also finds by the words people actually type", () => {
    expect(names("lol")).toContain("😂");
    expect(names("party")).toEqual(expect.arrayContaining(["🎉", "🥳"]));
    expect(names("thanks")).toContain("🙏");
    expect(names("football")).toContain("⚽");
  });

  it("is empty for nothing, and for nothing found; and is capped", () => {
    expect(names("")).toEqual([]);
    expect(names("   ")).toEqual([]);
    expect(names("zzzzqq")).toEqual([]);
    expect(names("face", 10)).toHaveLength(10);
    expect(names("flag").length).toBeLessThanOrEqual(120);
  });

  it("starts with the old picker's emoji, then puts what was used first", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(readRecentEmoji(storage)).toEqual([...DEFAULT_RECENT]);
    expect(DEFAULT_RECENT).toContain("🎉");
    rememberEmoji("🪅", storage);
    rememberEmoji("👋🏽", storage);
    rememberEmoji("🪅", storage);
    const recent = readRecentEmoji(storage);
    expect(recent.slice(0, 2)).toEqual(["🪅", "👋🏽"]);
    expect(recent).toHaveLength(DEFAULT_RECENT.length);
    expect(new Set(recent).size).toBe(recent.length);
    for (let i = 0; i < 60; i++) rememberEmoji(all[i]!.char, storage);
    expect(readRecentEmoji(storage)).toHaveLength(Math.max(RECENT_MAX, DEFAULT_RECENT.length));
    kept.set("up.emoji.recent", "{broken");
    expect(readRecentEmoji(storage)).toEqual([...DEFAULT_RECENT]);
    kept.set("up.emoji.recent", JSON.stringify(["x".repeat(40), 7, "👍"]));
    expect(readRecentEmoji(storage)[0]).toBe("👍");
  });

  it("knows a recent emoji by name even in a skin tone", () => {
    expect(findEmoji(categories, "👋🏽")?.name).toBe("waving hand");
    expect(findEmoji(categories, "☝🏽")?.name).toBe("index pointing up");
    expect(findEmoji(categories, "🤝🏽")?.name).toBe("handshake");
    expect(findEmoji(categories, "not an emoji")).toBeUndefined();
    for (const char of [...DEFAULT_RECENT, ...QUICK_REACTIONS]) expect([char, Boolean(findEmoji(categories, char))]).toEqual([char, true]);
  });
});
