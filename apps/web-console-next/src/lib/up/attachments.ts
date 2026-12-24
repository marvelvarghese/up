/**
 * Attachments (up-messenger UP5): images, files and voice notes, END-TO-END
 * ENCRYPTED.
 *
 * The sender's browser seals the file under a FRESH random AES-256-GCM key
 * (WebCrypto) and uploads only the ciphertext (`POST …/attachments`). The
 * reference to it — the id the server gave, the key, a digest of the
 * ciphertext, and the file's type, name, size and (for images and voice)
 * dimensions or duration — rides inside an ordinary Signal-encrypted text
 * message (`attachment` on the wire's text payload). The server stores bytes
 * it cannot read and never learns a name, a type or a key.
 *
 * Sealed file: 12-byte IV || AES-GCM(key, padded bytes), with this format's
 * name as additional data. Padded (one 0x80, then zeros) to a multiple of
 * 4 KiB, so the stored size says less about the file's.
 *
 * The receiver checks the SHA-256 of what it downloaded against the digest
 * in the message before decrypting, so a swapped object is refused, not
 * opened. Nothing here logs, and nothing imports React.
 */

import { locale, number, t } from "../i18n";
import { fromBase64, toBase64 } from "./base64";
import { encodeToFit, type Encoder } from "./image";
import { validateWaveform } from "./media/waveform";

export const ATTACHMENT_FORMAT = "up-attachment:v1";
/** The largest file a member may send, before sealing (matches the server's limit). */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
const PAD = 4096;
const IV_BYTES = 12;
/** A file name, in UTF-16 code units. */
export const MAX_ATTACHMENT_NAME = 200;
/** Longest voice note, in milliseconds. */
export const MAX_VOICE_MS = 15 * 60 * 1000;
/**
 * A photo's preview (UP-20): a small JPEG or WebP carried inside the
 * encrypted message, so the chat shows the picture before (or without)
 * downloading the file. At most this many bytes.
 */
export const THUMBNAIL_MAX_BYTES = 16 * 1024;
/** The preview's longer side, tried largest first until it fits. */
export const THUMBNAIL_SIZES = [320, 256, 200, 160, 128, 96] as const;

export type AttachmentKind = "image" | "file" | "voice";

/** What a message carries about its attachment. All of it is end-to-end encrypted. */
export interface AttachmentRef {
  kind: AttachmentKind;
  /** `att_<32 hex>`: the server's id for the ciphertext. */
  id: string;
  /** AES-256-GCM key, raw 32 bytes, standard base64. */
  key: string;
  /** SHA-256 of the stored ciphertext, standard base64. */
  digest: string;
  /** The file's MIME type, as the sender's browser reported it. */
  mime: string;
  /** The file's name (files only; images and voice notes may omit it). */
  name?: string;
  /** Plaintext size in bytes. */
  size: number;
  /** Images: pixel dimensions. */
  width?: number;
  height?: number;
  /** Voice notes: length in milliseconds. */
  durationMs?: number;
  /** Images: a JPEG or WebP preview of at most THUMBNAIL_MAX_BYTES, standard base64 (UP-20). */
  thumbnail?: string;
  /** Photos sent together (up-media MD-1): which album, and this photo's place in it. */
  album?: AttachmentAlbum;
  /**
   * A video (up-media MD-3): a `file` whose type is `video/*`, with this
   * marker. Not a kind of its own, because a client that does not know a kind
   * refuses the whole message, and one that does not know this marker shows a
   * file it can download. `thumbnail`, `width` and `height` are its first frame.
   */
  video?: { durationMs: number };
  /**
   * Voice notes: the note's shape (up-media MD-4), base64 of at most 64
   * bytes, one loudness per bar. A client that does not know it plays the
   * note without one.
   */
  waveform?: string;
}

/** Longest video length a reference may claim, in milliseconds. */
export const MAX_VIDEO_MS = 24 * 60 * 60 * 1000;

/** True for an attachment to show as a video. */
export function isVideo(ref: Pick<AttachmentRef, "kind" | "video">): boolean {
  return ref.kind === "file" && ref.video !== undefined;
}

/**
 * Several photos sent in one go (up-media MD-1). Each photo is still its own
 * message, so a client that does not know albums shows them one by one.
 */
export interface AttachmentAlbum {
  /** 16 lowercase hex characters, the same on every photo of the album. */
  id: string;
  /** 0-based place in the album. */
  index: number;
  /** How many photos were sent together. */
  count: number;
}

/** The most photos one album holds. */
export const MAX_ALBUM = 30;
const ALBUM_ID = /^[0-9a-f]{16}$/;

/** A well-formed album marker, or undefined: a bad one is dropped and the photo kept. */
export function validateAlbum(value: unknown): AttachmentAlbum | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const a = value as Record<string, unknown>;
  if (typeof a.id !== "string" || !ALBUM_ID.test(a.id)) return undefined;
  const { index, count } = a;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 2 || count > MAX_ALBUM) return undefined;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count) return undefined;
  return { id: a.id, index, count };
}

export class AttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

const ATT_ID = /^att_[0-9a-f]{32}$/;
const KEY_B64 = /^[A-Za-z0-9+/]{43}=$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}(;[ -~]{0,64})?$/i;

const aad = () => new TextEncoder().encode(ATTACHMENT_FORMAT) as BufferSource;

/** Check a reference: what a sender may send and what a receiver accepts. */
export function validateAttachmentRef(value: unknown): AttachmentRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AttachmentError("not an object");
  const r = value as Record<string, unknown>;
  if (r.kind !== "image" && r.kind !== "file" && r.kind !== "voice") throw new AttachmentError("bad kind");
  if (typeof r.id !== "string" || !ATT_ID.test(r.id)) throw new AttachmentError("bad id");
  if (typeof r.key !== "string" || !KEY_B64.test(r.key)) throw new AttachmentError("bad key");
  if (typeof r.digest !== "string" || !KEY_B64.test(r.digest)) throw new AttachmentError("bad digest");
  if (typeof r.mime !== "string" || !MIME.test(r.mime)) throw new AttachmentError("bad type");
  if (r.kind === "image" && !/^image\//i.test(r.mime)) throw new AttachmentError("bad image type");
  if (r.kind === "voice" && !/^audio\//i.test(r.mime)) throw new AttachmentError("bad voice type");
  const size = r.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > ATTACHMENT_MAX_BYTES) {
    throw new AttachmentError("bad size");
  }
  const ref: AttachmentRef = { kind: r.kind, id: r.id, key: r.key, digest: r.digest, mime: r.mime, size };
  if (r.name !== undefined) {
    if (typeof r.name !== "string" || r.name.length === 0 || r.name.length > MAX_ATTACHMENT_NAME || /[\u0000-\u001f/\\]/.test(r.name)) {
      throw new AttachmentError("bad name");
    }
    ref.name = r.name;
  }
  if (r.width !== undefined || r.height !== undefined) {
    const ok = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 16384;
    if (!ok(r.width) || !ok(r.height)) throw new AttachmentError("bad dimensions");
    ref.width = r.width as number;
    ref.height = r.height as number;
  }
  if (r.durationMs !== undefined) {
    const d = r.durationMs;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > MAX_VOICE_MS) throw new AttachmentError("bad duration");
    ref.durationMs = d;
  }
  // A preview that is not one is dropped, not the message: the photo itself
  // still opens. Clients older than UP-20 send none and ignore it.
  // A video marker that is not one is dropped too: the file still downloads.
  if (ref.kind === "file" && /^video\//i.test(ref.mime) && r.video && typeof r.video === "object" && !Array.isArray(r.video)) {
    const d = (r.video as Record<string, unknown>).durationMs;
    if (typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= MAX_VIDEO_MS) ref.video = { durationMs: d };
  }
  if ((ref.kind === "image" || ref.video) && typeof r.thumbnail === "string" && isThumbnail(r.thumbnail)) ref.thumbnail = r.thumbnail;
  const waveform = ref.kind === "voice" ? validateWaveform(r.waveform) : undefined;
  if (waveform) ref.waveform = waveform;
  const album = ref.kind === "image" ? validateAlbum(r.album) : undefined;
  if (album) ref.album = album;
  return ref;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Base64 of a JPEG or WebP of at most THUMBNAIL_MAX_BYTES. */
export function isThumbnail(value: string): boolean {
  if (value.length % 4 !== 0 || value.length > Math.ceil(THUMBNAIL_MAX_BYTES / 3) * 4 || !BASE64.test(value)) return false;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(value);
  } catch {
    return false;
  }
  return bytes.length <= THUMBNAIL_MAX_BYTES && thumbnailType(bytes) !== null;
}

/** The preview's type, from its first bytes; null when it is neither JPEG nor WebP. */
export function thumbnailType(bytes: Uint8Array): "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A `data:` URL for a validated preview (the page's policy allows `data:` images). */
export function thumbnailUrl(thumbnail: string): string | null {
  if (!isThumbnail(thumbnail)) return null;
  return `data:${thumbnailType(fromBase64(thumbnail))};base64,${thumbnail}`;
}

/** Make a photo's preview with `encode` (the browser's canvas): base64, or undefined when none fits. */
export async function makeThumbnail(encode: Encoder): Promise<string | undefined> {
  try {
    const encoded = await encodeToFit(encode, { maxBytes: THUMBNAIL_MAX_BYTES, sizes: THUMBNAIL_SIZES });
    const thumbnail = toBase64(new Uint8Array(await encoded.blob.arrayBuffer()));
    return isThumbnail(thumbnail) ? thumbnail : undefined;
  } catch {
    return undefined;
  }
}

function pad(bytes: Uint8Array): Uint8Array {
  const length = Math.ceil((bytes.length + 1) / PAD) * PAD;
  const out = new Uint8Array(length);
  out.set(bytes);
  out[bytes.length] = 0x80;
  return out;
}

function unpad(bytes: Uint8Array): Uint8Array {
  let end = bytes.length - 1;
  while (end >= 0 && bytes[end] === 0) end--;
  if (end < 0 || bytes[end] !== 0x80) throw new AttachmentError("not padded");
  return bytes.subarray(0, end);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}

export interface Sealed {
  /** What to upload. */
  ciphertext: Uint8Array;
  /** The key, raw, base64. */
  key: string;
  /** SHA-256 of `ciphertext`, base64. */
  digest: string;
}

/** Seal a file's bytes under a fresh key. */
export async function sealAttachment(plaintext: Uint8Array): Promise<Sealed> {
  if (plaintext.byteLength < 1) throw new AttachmentError(t("attachments.thatFileIsEmpty"));
  if (plaintext.byteLength > ATTACHMENT_MAX_BYTES) throw new AttachmentError(t("attachments.filesCanBeAtMost25"));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad() }, key, pad(plaintext) as BufferSource),
  );
  const ciphertext = new Uint8Array(IV_BYTES + sealed.byteLength);
  ciphertext.set(iv);
  ciphertext.set(sealed, IV_BYTES);
  return { ciphertext, key: toBase64(raw), digest: await sha256(ciphertext) };
}

/** Open what was downloaded for `ref`. Throws `AttachmentError` if it is not that attachment. */
export async function openAttachment(ref: Pick<AttachmentRef, "key" | "digest">, ciphertext: Uint8Array): Promise<Uint8Array> {
  if (ciphertext.byteLength <= IV_BYTES + 16) throw new AttachmentError("too short");
  if ((await sha256(ciphertext)) !== ref.digest) throw new AttachmentError(t("attachments.thisFileIsNotTheOne"));
  const key = await crypto.subtle.importKey("raw", fromBase64(ref.key) as BufferSource, "AES-GCM", false, ["decrypt"]);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ciphertext.subarray(0, IV_BYTES) as BufferSource, additionalData: aad() },
      key,
      ciphertext.subarray(IV_BYTES) as BufferSource,
    );
  } catch {
    throw new AttachmentError(t("attachments.thisFileCouldNotBeDecrypted"));
  }
  return unpad(new Uint8Array(plain));
}

/**
 * The body a message with an attachment travels with, for a client that does not draw attachments. On the wire,
 * so always English whatever the sender's language (RC-1); what is shown is `attachmentText` (last-words.ts).
 */
export function attachmentLabel(ref: Pick<AttachmentRef, "kind" | "name" | "durationMs" | "video">): string {
  if (ref.kind === "image") return "📷 Photo";
  if (ref.kind === "file" && ref.video) return `🎥 Video${ref.video.durationMs ? ` (${formatDuration(ref.video.durationMs)})` : ""}`;
  if (ref.kind === "voice") return `🎤 Voice message${ref.durationMs ? ` (${formatDuration(ref.durationMs)})` : ""}`;
  return `📄 ${ref.name ?? t("common.file")}`;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function inUnit(value: number, unit: string, digits: number): string {
  return new Intl.NumberFormat(locale(), { style: "unit", unit, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${number(bytes)} B`;
  if (bytes < 1024 * 1024) return inUnit(Math.round(bytes / 1024), "kilobyte", 0);
  return inUnit(bytes / (1024 * 1024), "megabyte", 1);
}

/**
 * What `Messenger.sendAttachment` is given: the bytes, and everything about
 * them that goes into the reference. The id, key, digest and size are made
 * when it is sealed.
 */
export type AttachmentSource = { bytes: Uint8Array } & Omit<AttachmentRef, "id" | "key" | "digest" | "size">;

/** Decide how a picked file is sent. */
export function kindOf(mime: string): AttachmentKind {
  if (/^image\/(jpeg|png|webp|gif)$/i.test(mime)) return "image";
  return "file";
}

/** A safe name for a picked file. */
export function cleanName(name: string): string | undefined {
  const cleaned = name.replace(/[\u0000-\u001f/\\]/g, "_").trim().slice(0, MAX_ATTACHMENT_NAME);
  return cleaned || undefined;
}

/** A MIME type the receiver will accept, for a picked file. */
export function cleanMime(mime: string, kind: AttachmentKind): string {
  if (MIME.test(mime)) return mime;
  return kind === "voice" ? "audio/webm" : "application/octet-stream";
}

/** How much the page keeps open at once (HD-10): past either, what no view is showing goes first, oldest use first. */
export const ATTACHMENT_CACHE_LIMITS = { maxEntries: 120, maxBytes: 192 * 1024 * 1024 } as const;

interface CachedAttachment {
  promise: Promise<string>;
  /** The object URL, once made. */
  url: string | null;
  bytes: number;
  /** Views showing it now: it is not dropped under them. */
  users: number;
}

/**
 * Opened attachments, kept as object URLs so a re-render does not download again.
 * Kept by the ciphertext's digest, not the id: an attachment still waiting to be uploaded carries a
 * local id that the server's replaces (up-media MD-1), and its digest is the same before and after.
 *
 * Bounded (HD-10): an object URL pins the decrypted file in memory until it is revoked, so the
 * cache holds at most `limits` and revokes what it lets go: on eviction, when the message is
 * gone (`forget`), and when the provider that owns it goes (`dispose`).
 */
export class AttachmentCache {
  /** In order of last use: the first is the first to go. */
  private readonly entries = new Map<string, CachedAttachment>();
  private total = 0;

  constructor(
    private readonly download: (id: string, ref: AttachmentRef) => Promise<Uint8Array>,
    private readonly createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
    private readonly revokeUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
    private readonly limits: { maxEntries: number; maxBytes: number } = ATTACHMENT_CACHE_LIMITS,
  ) {}

  url(ref: AttachmentRef): Promise<string> {
    const found = this.entries.get(ref.digest);
    if (found) {
      // Used again: last in line to go.
      this.entries.delete(ref.digest);
      this.entries.set(ref.digest, found);
      return found.promise;
    }
    return this.add(
      ref.digest,
      this.download(ref.id, ref)
        .then((ciphertext) => openAttachment(ref, ciphertext))
        .then((plain) => new Blob([plain as BlobPart], { type: ref.mime })),
    );
  }

  /** True when this attachment is already open here (or on its way): showing it costs no new download. */
  has(ref: Pick<AttachmentRef, "digest">): boolean {
    return this.entries.has(ref.digest);
  }

  /** Remember the sender's own file by its attachment's digest, so it shows without a download. */
  seed(digest: string, blob: Blob): void {
    this.drop(digest);
    void this.add(digest, Promise.resolve(blob));
  }

  private add(digest: string, blob: Promise<Blob>): Promise<string> {
    const entry: CachedAttachment = { promise: Promise.resolve(""), url: null, bytes: 0, users: 0 };
    entry.promise = blob.then(
      (opened) => {
        const url = this.createUrl(opened);
        if (this.entries.get(digest) !== entry) {
          // Let go while it was being opened: whoever asked still gets it shown once, then it is released.
          setTimeout(() => this.revokeUrl(url), 60_000);
          return url;
        }
        entry.url = url;
        entry.bytes = opened.size;
        this.total += opened.size;
        this.trim();
        return url;
      },
      (error) => {
        if (this.entries.get(digest) === entry) this.entries.delete(digest);
        throw error;
      },
    );
    entry.promise.catch(() => undefined);
    this.entries.set(digest, entry);
    return entry.promise;
  }

  /** A view is showing this attachment. Call the result when it stops. */
  retain(digest: string): () => void {
    const entry = this.entries.get(digest);
    if (!entry) return () => undefined;
    entry.users++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.users--;
      if (this.entries.get(digest) === entry) this.trim();
    };
  }

  /** The message is gone (deleted, or its timer ran out): its file is not kept open. */
  forget(digest: string): void {
    this.drop(digest);
  }

  /** Let everything go: the provider that owned this cache is gone. */
  dispose(): void {
    for (const digest of [...this.entries.keys()]) this.drop(digest);
  }

  /** How many attachments are open, and their size: for tests and diagnostics. */
  get size(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.total };
  }

  private drop(digest: string): void {
    const entry = this.entries.get(digest);
    if (!entry) return;
    this.entries.delete(digest);
    if (entry.url !== null) {
      this.total -= entry.bytes;
      this.revokeUrl(entry.url);
    }
  }

  private trim(): void {
    if (this.entries.size <= this.limits.maxEntries && this.total <= this.limits.maxBytes) return;
    for (const [digest, entry] of this.entries) {
      if (this.entries.size <= this.limits.maxEntries && this.total <= this.limits.maxBytes) return;
      // Not what a view is showing, and not what is still being opened.
      if (entry.users > 0 || entry.url === null) continue;
      this.drop(digest);
    }
  }
}
