/**
 * Text that follows the reader's text size (up-reach RC-5).
 *
 * Much of Up's type is written in pixels (`text-[16px]`, `leading-[34px]`),
 * and a pixel size ignores both the browser's font-size setting and the size
 * a person picks in Settings → Appearance, which work by changing the root
 * font size. This turns every `font-size` and `line-height` given in pixels
 * into the same size in rem (16 px = 1 rem) as the stylesheet is built, so
 * all text scales together and no component has to change. Only those two
 * properties: boxes, icons and touch targets keep their pixel sizes.
 */
const PX = /(-?\d*\.?\d+)px\b/g;

module.exports = () => ({
  postcssPlugin: "up-font-rem",
  Declaration(decl) {
    if (decl.prop !== "font-size" && decl.prop !== "line-height") return;
    if (!decl.value.includes("px")) return;
    decl.value = decl.value.replace(PX, (_, n) => {
      const rem = Number(n) / 16;
      return `${Number(rem.toFixed(5))}rem`;
    });
  },
});
module.exports.postcss = true;
