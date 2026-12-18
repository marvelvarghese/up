"""Draws Up's mark into every icon slot: the native apps' icons and launch
screens, and the web app's icons (UP-26).

The mark is an upward chevron on the accent colour, the same geometry as
apps/web-console-next/src/components/up/up-mark.tsx: the path
"M6 14.5 12 8.5l6 6" in a 24-unit box, drawn in the middle 58% of the tile,
stroke 2.6 units, round caps and joins.

The accent is Up's petrol (--up-accent in globals.css, hsl(184 84% 25%)).

Run from apps/mobile, with Pillow installed (pip install pillow):

    python3 scripts/icons.py

Output is committed; re-run only when the mark or the accent changes. It
replaces scripts/icons.swift, which drew the same slots but only on a Mac.
"""

from __future__ import annotations

import os
from PIL import Image, ImageDraw

ACCENT = (0x0A, 0x6E, 0x75)  # #0A6E75, hsl(184 84% 25%)
WHITE = (255, 255, 255)
SUPERSAMPLE = 4  # draw large, then shrink: smooth edges without a vector renderer

RES = "android/app/src/main/res"
IOS_ASSETS = "ios/App/App/Assets.xcassets"
WEB_ICONS = "../web-console-next/public/icons"


def chevron(draw: ImageDraw.ImageDraw, cx: float, cy: float, glyph: float) -> None:
    """The chevron, centred on (cx, cy), in a box `glyph` wide."""
    unit = glyph / 24
    ox, oy = cx - glyph / 2, cy - glyph / 2
    points = [(ox + x * unit, oy + y * unit) for x, y in ((6, 14.5), (12, 8.5), (18, 14.5))]
    width = 2.6 * unit
    draw.line(points, fill=WHITE, width=round(width), joint="curve")
    # Round caps: Pillow's lines end square, so finish each end with a disc.
    r = width / 2
    for x, y in (points[0], points[-1]):
        draw.ellipse((x - r, y - r, x + r, y + r), fill=WHITE)


def icon(size: int, *, inset: float = 0.0, corner: float = 0.0, tile: bool = True, scale: float = 0.58) -> Image.Image:
    """One square icon.

    inset:  fraction of the canvas left clear around the tile.
    corner: the tile's corner radius as a fraction of the tile (0: square, 0.5: round).
    tile:   False draws only the chevron, on transparency (Android's adaptive foreground).
    scale:  the chevron's box as a fraction of the tile.
    """
    s = size * SUPERSAMPLE
    image = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    lo, hi = s * inset, s * (1 - inset)
    box = hi - lo
    if tile:
        if corner > 0:
            draw.rounded_rectangle((lo, lo, hi - 1, hi - 1), radius=box * corner, fill=ACCENT)
        else:
            draw.rectangle((lo, lo, hi - 1, hi - 1), fill=ACCENT)
    chevron(draw, s / 2, s / 2, box * scale)
    return image.resize((size, size), Image.LANCZOS)


def splash(w: int, h: int) -> Image.Image:
    """A launch screen: the accent edge to edge, the chevron in the middle, a fifth of the short side."""
    image = Image.new("RGB", (w * 2, h * 2), ACCENT)  # 2x is plenty for a flat fill and one stroke
    chevron(ImageDraw.Draw(image), w, h, min(w, h) * 2 / 5)
    return image.resize((w, h), Image.LANCZOS)


def write(image: Image.Image, path: str, *, opaque: bool = False) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if opaque:
        image = image.convert("RGB")
    image.save(path, optimize=True)
    print(f"wrote {path}")


def main() -> None:
    # iOS: one 1024 image, full bleed and square (the system rounds it), no alpha (App Store rule).
    write(icon(1024), f"{IOS_ASSETS}/AppIcon.appiconset/AppIcon-512@2x.png", opaque=True)

    # Android: legacy and round launcher icons (before API 26), and the
    # adaptive foreground: a 108dp canvas whose middle 72dp shows, so the
    # chevron is scaled into that.
    for name, px in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        write(icon(px, inset=0.04, corner=0.28), f"{RES}/mipmap-{name}/ic_launcher.png")
        write(icon(px, inset=0.04, corner=0.5), f"{RES}/mipmap-{name}/ic_launcher_round.png")
        write(icon(px * 108 // 48, tile=False, scale=0.58 * 72 / 108), f"{RES}/mipmap-{name}/ic_launcher_foreground.png")

    # Launch screens.
    for suffix in ("", "-1", "-2"):
        write(splash(2732, 2732), f"{IOS_ASSETS}/Splash.imageset/splash-2732x2732{suffix}.png")
    for folder, w, h in (
        ("drawable", 480, 320),
        ("drawable-port-mdpi", 320, 480), ("drawable-port-hdpi", 480, 800), ("drawable-port-xhdpi", 720, 1280),
        ("drawable-port-xxhdpi", 960, 1600), ("drawable-port-xxxhdpi", 1280, 1920),
        ("drawable-land-mdpi", 480, 320), ("drawable-land-hdpi", 800, 480), ("drawable-land-xhdpi", 1280, 720),
        ("drawable-land-xxhdpi", 1600, 960), ("drawable-land-xxxhdpi", 1920, 1280),
    ):
        write(splash(w, h), f"{RES}/{folder}/splash.png")

    # The web app (the PWA manifest and the browser tab): a rounded tile on
    # transparency, Apple's touch icon full bleed (iOS rounds it), and a
    # maskable icon full bleed with the chevron inside the 80% safe zone.
    write(icon(192, corner=0.28), f"{WEB_ICONS}/icon-192.png")
    write(icon(512, corner=0.28), f"{WEB_ICONS}/icon-512.png")
    write(icon(180), f"{WEB_ICONS}/apple-touch-icon.png", opaque=True)
    write(icon(512, scale=0.58 * 0.8), f"{WEB_ICONS}/icon-maskable-512.png", opaque=True)


if __name__ == "__main__":
    main()
