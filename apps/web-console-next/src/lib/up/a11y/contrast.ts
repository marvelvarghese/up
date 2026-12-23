/**
 * Contrast, as WCAG 2.2 measures it (up-reach RC-4), and the colour a
 * sender's name is written in.
 *
 * A name's colour comes from the person's id (a hue, so the same person is
 * the same colour everywhere). A fixed lightness does not work for every hue:
 * a yellow or a green of the same lightness as a blue is far paler to the
 * eye. So the lightness is chosen per hue, per theme, as the first one that
 * reaches the ratio against the bubble it is written on.
 */

export type Hsl = readonly [hue: number, saturation: number, lightness: number];

/** sRGB channels (0..1) of an HSL colour (h in degrees, s and l in percent). */
export function hslToRgb([h, s, l]: Hsl): [number, number, number] {
  const sat = s / 100;
  const light = l / 100;
  const chroma = (1 - Math.abs(2 * light - 1)) * sat;
  const sector = (((h % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] =
    sector < 1 ? [chroma, x, 0] : sector < 2 ? [x, chroma, 0] : sector < 3 ? [0, chroma, x] : sector < 4 ? [0, x, chroma] : sector < 5 ? [x, 0, chroma] : [chroma, 0, x];
  const m = light - chroma / 2;
  return [r + m, g + m, b + m];
}

/** WCAG relative luminance. */
export function luminance(color: Hsl): number {
  const [r, g, b] = hslToRgb(color).map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours, 1..21. */
export function contrastRatio(a: Hsl, b: Hsl): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The bubble a sender's name is written on (`--up-bubble-other` in globals.css), per theme. */
export const SENDER_NAME_SURFACE = { light: [0, 0, 100], dark: [190, 12, 13] } as const satisfies Record<string, Hsl>;

/** Small text needs 4.5:1; a little over, so rounding in a browser's colour maths cannot take it under. */
export const SENDER_NAME_MIN_CONTRAST = 4.6;
const SATURATION = 55;

function lightnessFor(hue: number, surface: Hsl, from: number, step: number): number {
  for (let lightness = from; lightness >= 0 && lightness <= 100; lightness += step) {
    if (contrastRatio([hue, SATURATION, lightness], surface) >= SENDER_NAME_MIN_CONTRAST) return lightness;
  }
  return step < 0 ? 0 : 100;
}

/**
 * The colours of a sender's name for a hue: on the light bubble the lightest
 * shade at or under 44% that is dark enough, on the dark bubble the darkest
 * at or over 60% that is light enough.
 */
export function senderNameColors(hue: number): { light: string; dark: string } {
  const light = lightnessFor(hue, SENDER_NAME_SURFACE.light, 44, -1);
  const dark = lightnessFor(hue, SENDER_NAME_SURFACE.dark, 60, 1);
  return { light: `hsl(${hue} ${SATURATION}% ${light}%)`, dark: `hsl(${hue} ${SATURATION}% ${dark}%)` };
}
