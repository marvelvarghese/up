/**
 * Pictures made small enough to send (up-messenger UP7): the square crop of a
 * profile photo, and the resize-and-recompress loop that brings a photo to at
 * most 64 KiB and a Status image to at most 512 KiB. The geometry and the
 * loop are pure (the encoder is injected), so they are tested under Node; the
 * canvas encoder at the bottom is the browser's.
 */
import { t } from "../i18n";

export type ImageType = "image/webp" | "image/jpeg";

/** Encode the picture at `size` px (its longer side) and `quality` (0..1). */
export type Encoder = (size: number, quality: number, type: ImageType) => Promise<Blob>;

export const PROFILE_PHOTO_MAX_BYTES = 64 * 1024;
export const PROFILE_PHOTO_SIZES = [640, 512, 400, 320, 256, 192, 128] as const;
export const STATUS_IMAGE_SIZES = [1600, 1280, 1080, 900, 720, 540, 400] as const;
export const QUALITIES = [0.86, 0.78, 0.7, 0.6, 0.5, 0.4] as const;

export interface Encoded {
  blob: Blob;
  type: ImageType;
  size: number;
  quality: number;
}

/**
 * Step quality, then size, down until the result fits `maxBytes`. WebP when
 * the browser can write it (a browser that cannot hands back PNG for
 * `image/webp`), JPEG otherwise. Throws when even the smallest does not fit.
 */
export async function encodeToFit(
  encode: Encoder,
  options: { maxBytes: number; sizes: readonly number[]; qualities?: readonly number[] },
): Promise<Encoded> {
  const qualities = options.qualities ?? QUALITIES;
  let type: ImageType = "image/webp";
  for (const size of options.sizes) {
    for (const quality of qualities) {
      let blob = await encode(size, quality, type);
      if (blob.type !== type) {
        type = "image/jpeg";
        blob = await encode(size, quality, type);
      }
      if (blob.type !== type) throw new Error(t("image.thisBrowserCannotEncodeThePicture"));
      if (blob.size <= options.maxBytes) return { blob, type, size, quality };
    }
  }
  throw new Error(t("image.thatPictureCouldNotBeMade"));
}

/** A size that keeps the aspect ratio with the longer side at most `max`. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// ---------------------------------------------------------------------------
// The square cropper's geometry
// ---------------------------------------------------------------------------

export interface CropState {
  /** 1 = the image just covers the square; up to 4. */
  zoom: number;
  /** The image's centre offset from the square's centre, in viewport px. */
  x: number;
  y: number;
}

export const MAX_ZOOM = 4;

/** The displayed scale (viewport px per image px). */
export function cropScale(imageWidth: number, imageHeight: number, viewport: number, zoom: number): number {
  return (viewport / Math.min(imageWidth, imageHeight)) * Math.min(MAX_ZOOM, Math.max(1, zoom));
}

/** Keep the image covering the square: the offset may not reveal an edge. */
export function clampCrop(imageWidth: number, imageHeight: number, viewport: number, state: CropState): CropState {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, state.zoom));
  const scale = cropScale(imageWidth, imageHeight, viewport, zoom);
  const maxX = Math.max(0, (imageWidth * scale - viewport) / 2);
  const maxY = Math.max(0, (imageHeight * scale - viewport) / 2);
  return { zoom, x: Math.min(maxX, Math.max(-maxX, state.x)), y: Math.min(maxY, Math.max(-maxY, state.y)) };
}

/** The square of the source image the viewport shows: what is drawn into the photo. */
export function cropSource(
  imageWidth: number,
  imageHeight: number,
  viewport: number,
  state: CropState,
): { sx: number; sy: number; size: number } {
  const clamped = clampCrop(imageWidth, imageHeight, viewport, state);
  const scale = cropScale(imageWidth, imageHeight, viewport, clamped.zoom);
  const size = viewport / scale;
  const left = (viewport - imageWidth * scale) / 2 + clamped.x;
  const top = (viewport - imageHeight * scale) / 2 + clamped.y;
  const sx = Math.min(imageWidth - size, Math.max(0, -left / scale));
  const sy = Math.min(imageHeight - size, Math.max(0, -top / scale));
  return { sx, sy, size };
}

// ---------------------------------------------------------------------------
// The browser's encoder
// ---------------------------------------------------------------------------

/** Load a picked file as an image element (decoded). */
export function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(t("image.thatFileIsNotAPicture")));
    };
    image.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: ImageType, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t("image.thePictureCouldNotBeEncoded")))), type, quality),
  );
}

/** An encoder that draws `source` (a region of an image) into a canvas of the asked size. */
export function canvasEncoder(
  image: CanvasImageSource,
  region: { sx: number; sy: number; width: number; height: number },
): Encoder {
  return async (size, quality, type) => {
    const { width, height } = fitWithin(region.width, region.height, size);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("image.thisBrowserCannotDrawPictures"));
    context.imageSmoothingQuality = "high";
    if (type === "image/jpeg") {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, region.sx, region.sy, region.width, region.height, 0, 0, width, height);
    return toBlob(canvas, type, quality);
  };
}
