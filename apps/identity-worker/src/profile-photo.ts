import { PROFILE_LIMITS, type ProfilePhotoContentType } from "@saas/contracts/people";
import type { ProfilePhoto } from "@saas/db/identity";

// Profile photos and the about line (up-messenger UP7).
//
// NEITHER IS END-TO-END ENCRYPTED. This is a deliberate choice, the same one
// WhatsApp makes: the server stores the photo and shows it to every member of
// a workspace the person belongs to (risk UP-N). What the server does insist
// on is that a photo is SMALL and IS AN IMAGE of the type it claims: the
// bytes' magic numbers decide, never the name or the header alone. A PNG sent
// as image/webp is refused.

// ── The about line ──────────────────────────────────────────

/** C0 and C1 controls (newlines included), and the Unicode line and paragraph separators. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type AboutResult = { ok: true; value: string } | { ok: false; message: string };

/**
 * The about line: plain text on one line, at most 140 characters (code
 * points) after trimming. `null` and "" both clear it.
 */
export function validateAbout(raw: unknown): AboutResult {
  if (raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, message: "Must be a string or null" };
  const trimmed = raw.trim();
  if (CONTROL_RE.test(trimmed)) return { ok: false, message: "Must be plain text on one line" };
  if ([...trimmed].length > PROFILE_LIMITS.aboutMaxLength) {
    return { ok: false, message: `Must be at most ${PROFILE_LIMITS.aboutMaxLength} characters` };
  }
  return { ok: true, value: trimmed };
}

// ── What an uploaded photo is ───────────────────────────────

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * The image type the bytes say they are, or null for anything else.
 *
 *   JPEG: FF D8 FF (start of image, then a marker).
 *   WebP: "RIFF", a little-endian length that covers exactly the rest of the
 *         file, "WEBP", and a first chunk of VP8, VP8L or VP8X.
 *
 * Nothing is decoded: this proves the type, not that the picture is sound
 * (nor that it is square, which is the client's job). A browser decodes it
 * for display as it would any image from any site.
 */
export function sniffPhotoType(bytes: Uint8Array): ProfilePhotoContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 20 && ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) {
    const riffLength = (bytes[4]! | (bytes[5]! << 8) | (bytes[6]! << 16) | (bytes[7]! << 24)) >>> 0;
    if (riffLength + 8 !== bytes.length) return null;
    if (ascii(bytes, 12, "VP8 ") || ascii(bytes, 12, "VP8L") || ascii(bytes, 12, "VP8X")) return "image/webp";
  }
  return null;
}

/** The declared type, normalised, when it is one we accept; null otherwise. */
export function declaredPhotoType(header: string | null): ProfilePhotoContentType | null {
  const mime = header?.split(";")[0]?.trim().toLowerCase();
  return (PROFILE_LIMITS.photoContentTypes as readonly string[]).includes(mime ?? "")
    ? (mime as ProfilePhotoContentType)
    : null;
}

export type ReadBodyResult = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: "too_large" | "empty" };

/**
 * Read a request body, giving up as soon as it passes `limit` bytes: a large
 * upload is refused without ever being held in memory whole.
 */
export async function readCappedBody(request: Request, limit: number): Promise<ReadBodyResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) return { ok: false, reason: "too_large" };
  if (!request.body) return { ok: false, reason: "empty" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, reason: "too_large" };
    }
    chunks.push(value);
  }
  if (total === 0) return { ok: false, reason: "empty" };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/** The photo's version: the first 32 hex characters of the SHA-256 of its bytes. */
export async function photoVersion(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const byte of digest.slice(0, 16)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ── Serving a photo ─────────────────────────────────────────

function etagOf(version: string): string {
  return `"${version}"`;
}

/** Does `If-None-Match` already name this version? */
function notModified(request: Request, version: string): boolean {
  const header = request.headers.get("if-none-match");
  if (!header) return false;
  const tag = etagOf(version);
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .some((part) => part === tag || part === "*");
}

/**
 * The photo as an HTTP answer.
 *
 * CACHING. `Cache-Control: private` always: the answer depends on who asks,
 * so no shared cache may keep it. When the URL carries the photo's current
 * version (`?v=`, as every URL the API hands out does), the bytes at that URL
 * can never change, so a browser may keep them for a day without asking
 * again. Without it, or with a stale one, the browser must revalidate, and
 * the ETag (the version) makes that a 304.
 *
 * The day is also how long someone who has left a workspace keeps a copy they
 * already fetched. Nothing new reaches them: every request is checked.
 */
export function photoResponse(request: Request, photo: Pick<ProfilePhoto, "contentType" | "data" | "version">): Response {
  const url = new URL(request.url);
  const pinned = url.searchParams.get("v") === photo.version;
  const headers = new Headers({
    etag: etagOf(photo.version),
    "cache-control": pinned
      ? `private, max-age=${PROFILE_LIMITS.photoMaxAgeSeconds}, immutable`
      : "private, no-cache",
    "x-content-type-options": "nosniff",
    // Opened directly, it is an image and nothing else: no script, no frame.
    "content-security-policy": "default-src 'none'; sandbox",
    vary: "Authorization",
  });
  if (notModified(request, photo.version)) return new Response(null, { status: 304, headers });
  const bytes = base64ToBytes(photo.data);
  headers.set("content-type", photo.contentType);
  headers.set("content-length", String(bytes.byteLength));
  return new Response(bytes, { status: 200, headers });
}
