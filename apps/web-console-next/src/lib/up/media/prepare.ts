/**
 * From a picked, pasted or dropped file to what is sealed and sent
 * (up-media MD-1).
 *
 *   photo      a picture this browser can decode: shown in the preview, where
 *              it can be rotated and cropped; sent resized and re-encoded
 *              (photo.ts), unless the member chooses "send as a file"
 *   animation  a GIF: sent as it is, so it still moves; no editing
 *   file       everything else, and a photo sent as a file: the bytes as picked
 *
 * Browser-only (it decodes with an <img> and draws on a canvas).
 */

import { ATTACHMENT_MAX_BYTES, cleanMime, cleanName, makeThumbnail, type AttachmentAlbum } from "../attachments";
import { canvasEncoder, loadImage } from "../image";
import { canvasBlob, drawEdited, NO_EDITS, photoName, PHOTO_MAX_SIDE, PHOTO_QUALITY, PHOTO_TYPE, type PhotoEdits } from "./photo";

/** A picked file or a recording, ready to seal and send. */
export interface AttachInput {
  bytes: Uint8Array;
  kind: "image" | "file" | "voice";
  mime: string;
  name?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  thumbnail?: string;
  /** Photos sent together (MD-1). */
  album?: AttachmentAlbum;
}

/** The most items one send takes. */
export const MAX_PICKED = 20;

export type PickedType = "photo" | "animation" | "file";

export interface PickedItem {
  /** Stable for the preview's life. */
  key: string;
  file: File;
  type: PickedType;
  /** photo and animation: the decoded picture and its size. */
  image?: HTMLImageElement;
  width?: number;
  height?: number;
}

export const TOO_LARGE = "Files can be at most 25 MB.";

let counter = 0;

/** Look at one picked file: is it a photo this browser can show? Throws for an empty file. */
export async function inspectPicked(file: File): Promise<PickedItem> {
  if (file.size === 0) throw new Error("That file is empty.");
  const key = `picked-${++counter}`;
  const type = file.type.toLowerCase();
  if (!/^image\//.test(type) || type === "image/svg+xml") {
    if (file.size > ATTACHMENT_MAX_BYTES) throw new Error(TOO_LARGE);
    return { key, file, type: "file" };
  }
  try {
    const image = await loadImage(file);
    if (image.naturalWidth < 1 || image.naturalHeight < 1) throw new Error("no size");
    const animated = type === "image/gif";
    if (animated && file.size > ATTACHMENT_MAX_BYTES) throw new Error(TOO_LARGE);
    return { key, file, type: animated ? "animation" : "photo", image, width: image.naturalWidth, height: image.naturalHeight };
  } catch (error) {
    if (error instanceof Error && error.message === TOO_LARGE) throw error;
    // Not decodable here (a HEIC outside Safari, a broken file): it goes as a file.
    if (file.size > ATTACHMENT_MAX_BYTES) throw new Error(TOO_LARGE);
    return { key, file, type: "file" };
  }
}

async function asFile(file: File): Promise<AttachInput> {
  if (file.size > ATTACHMENT_MAX_BYTES) throw new Error(TOO_LARGE);
  const name = cleanName(file.name);
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    kind: "file",
    mime: cleanMime(file.type, "file"),
    ...(name ? { name } : {}),
  };
}

/**
 * What to send for one item of the preview. A photo is drawn with its edits
 * at no more than PHOTO_MAX_SIDE and encoded afresh, which leaves the file's
 * metadata behind; `sendAsFile` sends the picked bytes untouched instead.
 */
export async function prepareItem(item: PickedItem, options: { edits?: PhotoEdits; sendAsFile?: boolean } = {}): Promise<AttachInput> {
  if (item.type === "file" || !item.image || options.sendAsFile) return asFile(item.file);
  const width = item.width ?? item.image.naturalWidth;
  const height = item.height ?? item.image.naturalHeight;

  if (item.type === "animation") {
    const name = cleanName(item.file.name);
    const thumbnail = await makeThumbnail(canvasEncoder(item.image, { sx: 0, sy: 0, width, height }));
    return {
      bytes: new Uint8Array(await item.file.arrayBuffer()),
      kind: "image",
      mime: cleanMime(item.file.type, "image"),
      ...(name ? { name } : {}),
      width,
      height,
      ...(thumbnail ? { thumbnail } : {}),
    };
  }

  const canvas = drawEdited(item.image, width, height, options.edits ?? NO_EDITS, PHOTO_MAX_SIDE);
  const blob = await canvasBlob(canvas, PHOTO_TYPE, PHOTO_QUALITY);
  if (blob.type !== PHOTO_TYPE) throw new Error("This browser cannot encode the picture.");
  if (blob.size > ATTACHMENT_MAX_BYTES) throw new Error(TOO_LARGE);
  const thumbnail = await makeThumbnail(canvasEncoder(canvas, { sx: 0, sy: 0, width: canvas.width, height: canvas.height }));
  const name = photoName(cleanName(item.file.name));
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    kind: "image",
    mime: PHOTO_TYPE,
    ...(name ? { name } : {}),
    width: canvas.width,
    height: canvas.height,
    ...(thumbnail ? { thumbnail } : {}),
  };
}

/** A fresh album id: 64 random bits, hex. */
export function newAlbumId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Mark the photos of one send as an album, when there are at least two. */
export function markAlbum(inputs: AttachInput[]): AttachInput[] {
  const photos = inputs.filter((input) => input.kind === "image");
  if (photos.length < 2) return inputs;
  const id = newAlbumId();
  let index = 0;
  return inputs.map((input) => (input.kind === "image" ? { ...input, album: { id, index: index++, count: photos.length } } : input));
}
