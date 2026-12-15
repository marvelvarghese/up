// Draws Up's mark (an upward chevron on the accent colour, the same geometry
// as apps/web-console-next/src/components/up/up-mark.tsx) into every native
// icon slot. Run from apps/mobile:  swift scripts/icons.swift
// Output is committed; re-run only when the mark changes.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let accent = CGColor(srgbRed: 79 / 255, green: 70 / 255, blue: 229 / 255, alpha: 1) // #4F46E5, the web icons
let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)

/// `inset`: fraction of the canvas left around the tile (0 for full bleed).
/// `corner`: tile corner radius as a fraction of the tile (0 = square).
/// `tile`: false draws only the chevron (Android adaptive foreground).
func render(_ size: Int, inset: CGFloat, corner: CGFloat, tile: Bool, chevronScale: CGFloat = 0.58) -> Data {
  let s = CGFloat(size)
  let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let box = CGRect(x: s * inset, y: s * inset, width: s * (1 - 2 * inset), height: s * (1 - 2 * inset))
  if tile {
    ctx.setFillColor(accent)
    let r = box.width * corner
    ctx.addPath(CGPath(roundedRect: box, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.fillPath()
  }
  // The chevron: path "M6 14.5 12 8.5l6 6" in a 24-unit box, drawn in the
  // middle `chevronScale` of the tile, stroke 2.6 units, round caps.
  let glyph = box.width * chevronScale
  let unit = glyph / 24
  let ox = box.midX - glyph / 2
  let oy = box.midY - glyph / 2
  // CoreGraphics' y axis points up: flip the SVG's y.
  func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * unit, y: oy + (24 - y) * unit) }
  ctx.setStrokeColor(white)
  ctx.setLineWidth(2.6 * unit)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  ctx.move(to: p(6, 14.5))
  ctx.addLine(to: p(12, 8.5))
  ctx.addLine(to: p(18, 14.5))
  ctx.strokePath()
  let data = NSMutableData()
  let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
  CGImageDestinationFinalize(dest)
  return data as Data
}

func write(_ data: Data, _ path: String) {
  try! FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
  try! data.write(to: URL(fileURLWithPath: path))
  print("wrote \(path)")
}

// iOS: one 1024 image, full bleed and square (the system rounds it), no alpha needed.
write(render(1024, inset: 0, corner: 0, tile: true), "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")

// Android legacy launcher icons (pre-API 26) and round ones, per density.
let densities: [(String, Int)] = [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]
let res = "android/app/src/main/res"
for (name, px) in densities {
  write(render(px, inset: 0.04, corner: 0.28, tile: true), "\(res)/mipmap-\(name)/ic_launcher.png")
  write(render(px, inset: 0.04, corner: 0.5, tile: true), "\(res)/mipmap-\(name)/ic_launcher_round.png")
  // Adaptive foreground: 108dp canvas, the visible part is the middle 72dp;
  // the chevron sits in the middle of that, on a transparent background.
  let fg = px * 108 / 48
  write(render(fg, inset: 0, corner: 0, tile: false, chevronScale: 0.58 * 72 / 108), "\(res)/mipmap-\(name)/ic_launcher_foreground.png")
}

// Splash screens: the accent colour, edge to edge, with the mark's chevron in
// the middle (a fifth of the short side), at each slot's own size.
func splash(_ w: Int, _ h: Int) -> Data {
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.setFillColor(accent)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  let glyph = CGFloat(min(w, h)) / 5
  let unit = glyph / 24
  let ox = CGFloat(w) / 2 - glyph / 2
  let oy = CGFloat(h) / 2 - glyph / 2
  func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * unit, y: oy + (24 - y) * unit) }
  ctx.setStrokeColor(white)
  ctx.setLineWidth(2.6 * unit)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  ctx.move(to: p(6, 14.5))
  ctx.addLine(to: p(12, 8.5))
  ctx.addLine(to: p(18, 14.5))
  ctx.strokePath()
  let data = NSMutableData()
  let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
  CGImageDestinationFinalize(dest)
  return data as Data
}

for suffix in ["", "-1", "-2"] {
  write(splash(2732, 2732), "ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732\(suffix).png")
}
let splashes: [(String, Int, Int)] = [
  ("drawable", 480, 320),
  ("drawable-port-mdpi", 320, 480), ("drawable-port-hdpi", 480, 800), ("drawable-port-xhdpi", 720, 1280),
  ("drawable-port-xxhdpi", 960, 1600), ("drawable-port-xxxhdpi", 1280, 1920),
  ("drawable-land-mdpi", 480, 320), ("drawable-land-hdpi", 800, 480), ("drawable-land-xhdpi", 1280, 720),
  ("drawable-land-xxhdpi", 1600, 960), ("drawable-land-xxxhdpi", 1920, 1280),
]
for (dir, w, h) in splashes { write(splash(w, h), "\(res)/\(dir)/splash.png") }
