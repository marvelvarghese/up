import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contrastRatio, type Hsl } from "@web-console-next/lib/up/a11y/contrast";
import {
  APPEARANCE_KEY,
  CHAT_BACKGROUNDS,
  DEFAULT_APPEARANCE,
  TEXT_SIZES,
  appearanceCss,
  applyAppearance,
  parseAppearance,
  readAppearance,
  saveAppearance,
} from "@web-console-next/lib/up/appearance";

// up-reach RC-5: text size and chat background are this device's, kept in its
// storage; every font size follows the root size; every background keeps the
// text on it readable.

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../../../../apps/web-console-next");
const css = readFileSync(path.join(app, "src/styles/globals.css"), "utf8");

const hsl = (value: string): Hsl => {
  const m = /^([\d.]+) ([\d.]+)% ([\d.]+)%$/.exec(value)!;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};
function token(name: string, theme: "light" | "dark"): Hsl {
  const dark = css.indexOf(".dark {");
  const block = theme === "light" ? css.slice(0, dark) : css.slice(dark);
  const m = new RegExp(`--${name}:\\s*([\\d.]+ [\\d.]+% [\\d.]+%)`).exec(block);
  if (!m) throw new Error(`--${name} not found for ${theme}`);
  return hsl(m[1]!);
}

function memory(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  } as unknown as Storage & { data: Map<string, string> };
}

describe("RC-5 appearance", () => {
  it("defaults to the system's text size and the theme's own background, and stores nothing for that", () => {
    const store = memory();
    expect(readAppearance(store)).toEqual(DEFAULT_APPEARANCE);
    saveAppearance(DEFAULT_APPEARANCE, store);
    expect(store.data.size).toBe(0);
    // "Default" is 100% of whatever the device's own text size is.
    expect(TEXT_SIZES.find((size) => size.id === "default")!.percent).toBe(100);
  });

  it("keeps a choice on the device and reads it back; anything it does not know becomes the default", () => {
    const store = memory();
    saveAppearance({ textSize: "large", background: { light: "sand", dark: "ink" } }, store);
    expect(JSON.parse(store.data.get(APPEARANCE_KEY)!)).toEqual({ textSize: "large", background: { light: "sand", dark: "ink" } });
    expect(readAppearance(store)).toEqual({ textSize: "large", background: { light: "sand", dark: "ink" } });
    // Going back to the defaults forgets the key.
    saveAppearance(DEFAULT_APPEARANCE, store);
    expect(store.data.has(APPEARANCE_KEY)).toBe(false);

    expect(parseAppearance("not json")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(JSON.stringify({ textSize: "enormous", background: { light: "ink", dark: 7 } }))).toEqual(DEFAULT_APPEARANCE);
    // A dark background is not offered for the light theme, and the other way round.
    expect(parseAppearance(JSON.stringify({ background: { light: "sky", dark: "sky" } })).background).toEqual({ light: "sky", dark: "default" });
  });

  it("puts a choice on the root element as attributes, and a default as none", () => {
    const attributes = new Map<string, string>();
    const root = { setAttribute: (k: string, v: string) => void attributes.set(k, v), removeAttribute: (k: string) => void attributes.delete(k) };
    applyAppearance({ textSize: "larger", background: { light: "rose", dark: "default" } }, root);
    expect(Object.fromEntries(attributes)).toEqual({ "data-up-text": "larger", "data-up-bg-light": "rose" });
    applyAppearance(DEFAULT_APPEARANCE, root);
    expect(attributes.size).toBe(0);
  });

  it("the stylesheet has exactly the rules for the choices on offer", () => {
    const block = css.slice(css.indexOf("/* appearance:begin */") + "/* appearance:begin */".length, css.indexOf("/* appearance:end */")).trim();
    expect(block).toBe(appearanceCss());
    // The theme's own background is the first of each list.
    expect(hsl(CHAT_BACKGROUNDS.light[0].hsl)).toEqual(token("up-thread", "light"));
    expect(hsl(CHAT_BACKGROUNDS.dark[0].hsl)).toEqual(token("up-thread", "dark"));
  });

  it.each(["light", "dark"] as const)("every %s background keeps what is written on it readable, and the bubbles apart from it", (theme) => {
    for (const option of CHAT_BACKGROUNDS[theme]) {
      const background = hsl(option.hsl);
      // Text straight on the thread: secondary text (hints, the empty chat) and the accent (links, the unread divider).
      expect(contrastRatio(token("muted-foreground", theme), background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(token("foreground", theme), background)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(token("up-accent", theme), background)).toBeGreaterThanOrEqual(4.5);
    }
    // Ids are unique within a theme, and "default" is offered in both.
    const ids = CHAT_BACKGROUNDS[theme].map((option) => option.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("default");
  });
});

describe("RC-5 font sizes follow the root size", () => {
  const require = createRequire(import.meta.url);
  const plugin = require(path.join(app, "postcss-font-rem.cjs")) as () => { Declaration(decl: { prop: string; value: string }): void };
  const run = (prop: string, value: string) => {
    const decl = { prop, value };
    plugin().Declaration(decl);
    return decl.value;
  };

  it("turns pixel font sizes and line heights into rem, and nothing else", () => {
    expect(run("font-size", "16px")).toBe("1rem");
    expect(run("font-size", "14.5px")).toBe("0.90625rem");
    expect(run("font-size", "11px")).toBe("0.6875rem");
    expect(run("line-height", "34px")).toBe("2.125rem");
    expect(run("font-size", "clamp(14px, 2vw, 18px)")).toBe("clamp(0.875rem, 2vw, 1.125rem)");
    // Already relative, or not a text size: left alone.
    expect(run("font-size", "0.875rem")).toBe("0.875rem");
    expect(run("line-height", "1.35")).toBe("1.35");
    expect(run("width", "44px")).toBe("44px");
    expect(run("min-height", "44px")).toBe("44px");
    expect(run("padding", "12px 16px")).toBe("12px 16px");
  });

  it("is in the build's PostCSS chain, after Tailwind has written the sizes", () => {
    const config = readFileSync(path.join(app, "postcss.config.mjs"), "utf8");
    expect(config.indexOf("tailwindcss")).toBeGreaterThan(-1);
    expect(config.indexOf("./postcss-font-rem.cjs")).toBeGreaterThan(config.indexOf("tailwindcss"));
  });
});
