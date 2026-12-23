import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SENDER_NAME_SURFACE, contrastRatio, senderNameColors, type Hsl } from "@web-console-next/lib/up/a11y/contrast";

// up-reach RC-4: what is written on a bubble can be read. The numbers are
// WCAG 2.2's: 4.5:1 for text (names, times), 3:1 for icons (ticks, "not sent").
// The theme's colours are read from globals.css, so a change there is measured here.

const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../apps/web-console-next/src/styles/globals.css"), "utf8");

/** The value of a custom property in the light (`:root`) or the dark (`.dark`) block. */
function token(name: string, theme: "light" | "dark"): Hsl {
  const dark = css.indexOf(".dark {");
  const block = theme === "light" ? css.slice(0, dark) : css.slice(dark);
  const match = new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`).exec(block);
  if (!match) throw new Error(`--${name} not found for ${theme}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const parse = (hsl: string): Hsl => {
  const m = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(hsl)!;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};

describe("RC-4 contrast on bubbles", () => {
  it("measures as WCAG does", () => {
    expect(contrastRatio([0, 0, 0], [0, 0, 100])).toBeCloseTo(21, 5);
    expect(contrastRatio([0, 0, 100], [0, 0, 100])).toBe(1);
    // #767676 on white is the well-known 4.54:1.
    expect(contrastRatio([0, 0, 46.3], [0, 0, 100])).toBeCloseTo(4.54, 1);
  });

  it("the surface the names are measured against is the theme's bubble", () => {
    expect(token("up-bubble-other", "light")).toEqual([...SENDER_NAME_SURFACE.light]);
    expect(token("up-bubble-other", "dark")).toEqual([...SENDER_NAME_SURFACE.dark]);
  });

  it("every sender-name colour reaches 4.5:1 on its bubble, in both themes, and keeps its hue", () => {
    for (let hue = 0; hue < 360; hue++) {
      const colors = senderNameColors(hue);
      expect(parse(colors.light)[0]).toBe(hue);
      expect(contrastRatio(parse(colors.light), token("up-bubble-other", "light"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(parse(colors.dark), token("up-bubble-other", "dark"))).toBeGreaterThanOrEqual(4.5);
    }
    // The fixed lightness it replaces did not: this is what the audit counted.
    const failing = (surface: Hsl) => Array.from({ length: 360 }, (_, hue) => contrastRatio([hue, 55, 44], surface)).filter((ratio) => ratio < 4.5).length;
    expect([failing(token("up-bubble-other", "light")), failing(token("up-bubble-other", "dark"))]).toEqual([179, 206]);
  });

  it.each(["light", "dark"] as const)("times and ticks on bubbles reach their ratios (%s)", (theme) => {
    const own = token("up-bubble-own", theme);
    const other = token("up-bubble-other", theme);
    // Text: the time on an own bubble, and on someone else's.
    expect(contrastRatio(token("up-bubble-own-meta", theme), own)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token("muted-foreground", theme), other)).toBeGreaterThanOrEqual(4.5);
    // "Not sent" is a button with an icon and a label: held to the text ratio.
    expect(contrastRatio(token("up-bubble-own-danger", theme), own)).toBeGreaterThanOrEqual(4.5);
    // Icons: the read ticks in the accent colour.
    expect(contrastRatio(token("up-accent", theme), own)).toBeGreaterThanOrEqual(3);
    // Secondary text anywhere else it is used: the thread's background, a list row, a selected row.
    for (const surface of ["up-thread", "up-row", "up-accent-soft", "up-pane", "muted"]) {
      expect(contrastRatio(token("muted-foreground", theme), token(surface, theme))).toBeGreaterThanOrEqual(4.5);
    }
    // The plain red this replaced on an own bubble did not reach the ratio.
    expect(contrastRatio(token("destructive", theme), own)).toBeLessThan(4.5);
  });
});
