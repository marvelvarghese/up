/**
 * A photo made ready to send (up-media MD-1): rotated and cropped as the
 * member asked in the preview, at most 2048 px on its longer side, and
 * RE-ENCODED as a JPEG. Re-encoding through a canvas is what strips the
 * camera's metadata: the location, the device and the time the file carried
 * are not in the pixels, so they are not in what is sent.
 *
 * The geometry is pure and tested under Node; the canvas at the bottom is the
 * browser's.
 */
import { t } from "../../i18n";

/** A photo's longer side as sent, in pixels (the epic's decision 2). */
export const PHOTO_MAX_SIDE = 2048;
export const PHOTO_QUALITY = 0.85;
export const PHOTO_TYPE = "image/jpeg";

/** Clockwise quarter turns. */
export type Rotation = 0 | 90 | 180 | 270;

/** A rectangle in fractions (0..1) of the picture AS THE MEMBER SEES IT, after rotation. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhotoEdits {
  rotation: Rotation;
  /** Null: the whole picture. */
  crop: CropRect | null;
}

export const NO_EDITS: PhotoEdits = { rotation: 0, crop: null };
export const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };
/** The smallest crop, as a fraction of a side. */
export const MIN_CROP = 0.05;

export function rotateClockwise(rotation: Rotation): Rotation {
  return ((rotation + 90) % 360) as Rotation;
}

/** Keep a crop inside the picture and no smaller than MIN_CROP. */
export function clampCropRect(rect: CropRect): CropRect {
  const width = Math.min(1, Math.max(MIN_CROP, rect.width));
  const height = Math.min(1, Math.max(MIN_CROP, rect.height));
  return {
    x: Math.min(1 - width, Math.max(0, rect.x)),
    y: Math.min(1 - height, Math.max(0, rect.y)),
    width,
    height,
  };
}

/** True when the crop is (near enough) the whole picture. */
export function isFullCrop(rect: CropRect | null): boolean {
  return !rect || (rect.x < 0.001 && rect.y < 0.001 && rect.width > 0.999 && rect.height > 0.999);
}

/**
 * The same region after one more clockwise quarter turn of the picture, so a
 * crop made before rotating still frames the same thing.
 */
export function rotateCropClockwise(rect: CropRect): CropRect {
  // A point (u, v) of the picture lands at (1 - v, u) after a clockwise quarter turn.
  return { x: 1 - rect.y - rect.height, y: rect.x, width: rect.height, height: rect.width };
}

/** Move one edge or corner of a crop by a fraction of the picture; "move" drags the whole rectangle. */
export type CropHandle = "move" | "nw" | "ne" | "sw" | "se";

export function dragCrop(rect: CropRect, handle: CropHandle, dx: number, dy: number): CropRect {
  if (handle === "move") {
    return clampCropRect({ ...rect, x: rect.x + dx, y: rect.y + dy });
  }
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  if (handle === "nw" || handle === "sw") left = Math.min(right - MIN_CROP, Math.max(0, left + dx));
  if (handle === "ne" || handle === "se") right = Math.max(left + MIN_CROP, Math.min(1, right + dx));
  if (handle === "nw" || handle === "ne") top = Math.min(bottom - MIN_CROP, Math.max(0, top + dy));
  if (handle === "sw" || handle === "se") bottom = Math.max(top + MIN_CROP, Math.min(1, bottom + dy));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export interface EditGeometry {
  /** The region of the ORIGINAL image to draw, in its pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** That region's size as drawn, before the turn. */
  drawWidth: number;
  drawHeight: number;
  /** The canvas: the drawn region after the turn. */
  width: number;
  height: number;
  rotation: Rotation;
}

/**
 * Where to draw from and how big the result is: the crop (given in the
 * rotated picture's terms) taken back to the original's pixels, then scaled
 * so the longer side is at most `maxSide`. Never scales up.
 */
export function editGeometry(imageWidth: number, imageHeight: number, edits: PhotoEdits, maxSide: number): EditGeometry {
  const crop = clampCropRect(edits.crop ?? FULL_CROP);
  // The crop in the original's fractions: undo the turn.
  let fx = crop.x;
  let fy = crop.y;
  let fw = crop.width;
  let fh = crop.height;
  if (edits.rotation === 90) {
    fx = crop.y;
    fy = 1 - crop.x - crop.width;
    fw = crop.height;
    fh = crop.width;
  } else if (edits.rotation === 180) {
    fx = 1 - crop.x - crop.width;
    fy = 1 - crop.y - crop.height;
  } else if (edits.rotation === 270) {
    fx = 1 - crop.y - crop.height;
    fy = crop.x;
    fw = crop.height;
    fh = crop.width;
  }
  const sx = Math.round(fx * imageWidth);
  const sy = Math.round(fy * imageHeight);
  const sw = Math.max(1, Math.min(imageWidth - sx, Math.round(fw * imageWidth)));
  const sh = Math.max(1, Math.min(imageHeight - sy, Math.round(fh * imageHeight)));
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const drawWidth = Math.max(1, Math.round(sw * scale));
  const drawHeight = Math.max(1, Math.round(sh * scale));
  const turned = edits.rotation === 90 || edits.rotation === 270;
  return {
    sx,
    sy,
    sw,
    sh,
    drawWidth,
    drawHeight,
    width: turned ? drawHeight : drawWidth,
    height: turned ? drawWidth : drawHeight,
    rotation: edits.rotation,
  };
}

/** "IMG_0042.HEIC" -> "IMG_0042.jpg": the name says what the re-encoded file is. */
export function photoName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  return `${base || "photo"}.jpg`;
}

// ---------------------------------------------------------------------------
// The browser's canvas
// ---------------------------------------------------------------------------

/** Draw the edited picture into a new canvas, at most `maxSide` on its longer side. */
export function drawEdited(image: CanvasImageSource, imageWidth: number, imageHeight: number, edits: PhotoEdits, maxSide: number): HTMLCanvasElement {
  const g = editGeometry(imageWidth, imageHeight, edits, maxSide);
  const canvas = document.createElement("canvas");
  canvas.width = g.width;
  canvas.height = g.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(t("photo.thisBrowserCannotDrawPictures"));
  context.imageSmoothingQuality = "high";
  // A JPEG has no transparency: what was clear becomes white, not black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, g.width, g.height);
  context.translate(g.width / 2, g.height / 2);
  context.rotate((g.rotation * Math.PI) / 180);
  context.drawImage(image, g.sx, g.sy, g.sw, g.sh, -g.drawWidth / 2, -g.drawHeight / 2, g.drawWidth, g.drawHeight);
  return canvas;
}

export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t("photo.thePictureCouldNotBeEncoded")))), type, quality),
  );
}
