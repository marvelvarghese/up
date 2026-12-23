/**
 * Links in message text, and the preview a message carries (up-media MD-5).
 *
 * `linkify` splits text into plain runs and things to press: web addresses,
 * email addresses and phone numbers. It only ever produces `http:`, `https:`,
 * `mailto:` and `tel:` targets, built here from what matched; nothing from a
 * message is used as markup.
 *
 * A PREVIEW is made by the sender's device and travels inside the encrypted
 * message: a title, a description, the site's name and a small picture. The
 * recipient's device draws it from the message and contacts no one.
 *
 * Pure: nothing here touches the network or the page.
 */

import { isThumbnail } from "../attachments";

export type Segment =
  | { type: "text"; text: string }
  | { type: "link"; text: string; href: string; kind: "web" | "email" | "phone" };

const TRAILING = /[.,;:!?'"”’»…]+$/;

/** Take sentence punctuation, and a closing bracket with no opening one, off the end of a matched address. */
function trimAddress(raw: string): string {
  let out = raw;
  for (;;) {
    const before = out;
    out = out.replace(TRAILING, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
      if (out.endsWith(close) && out.split(close).length > out.split(open).length) out = out.slice(0, -1);
    }
    if (out === before) return out;
  }
}

/** The address as a link target: only http(s), with a host. Null for anything else. */
export function safeWebHref(raw: string): string | null {
  const candidate = /^www\./i.test(raw) ? `https://${raw}` : raw;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname.includes(".") || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const WEB = String.raw`(?:https?:\/\/|www\.)[^\s<>"'` + "`" + String.raw`]+`;
const EMAIL = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`;
const PHONE = String.raw`\+?\(?\d[\d\s().-]{5,20}\d`;
const TOKEN = new RegExp(`(${WEB})|(${EMAIL})|(${PHONE})`, "gi");

/** A phone number worth a `tel:` link: enough digits, and not a date or a time. */
function phoneHref(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const international = raw.trim().startsWith("+");
  if (digits.length > 15 || digits.length < (international ? 8 : 10)) return null;
  if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}/.test(raw) || /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}\b/.test(raw)) return null;
  // A decimal ("3.14159265358979") or a version ("1.2.3.4567890") is not a phone number:
  // after the first group, a phone number's groups have at least two digits.
  if (/^\d+\.\d+$/.test(raw.trim())) return null;
  const groups = raw.split(/\D+/).filter(Boolean);
  if (!international && groups.slice(1).some((group) => group.length < 2)) return null;
  return `tel:${international ? "+" : ""}${digits}`;
}

/** Split `text` into plain text and links, in order. Joining every segment's `text` gives `text` back. */
export function linkify(text: string): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  const push = (value: string) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last?.type === "text") last.text += value;
    else out.push({ type: "text", text: value });
  };
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    // Not in the middle of a word or a longer number ("v1.2.3.4567890123", "a@b" inside an address).
    if (start > 0 && /[\w@/.+-]/.test(text[start - 1]!)) continue;
    if (start < at) continue;
    let shown = match[0];
    let link: Segment | null = null;
    if (match[1]) {
      shown = trimAddress(shown);
      const href = safeWebHref(shown);
      if (href) link = { type: "link", text: shown, href, kind: "web" };
    } else if (match[2]) {
      link = { type: "link", text: shown, href: `mailto:${shown}`, kind: "email" };
    } else {
      shown = shown.replace(/[\s().-]+$/, "");
      const href = phoneHref(shown);
      const after = text[start + shown.length];
      if (href && !(after && /[\w@]/.test(after))) link = { type: "link", text: shown, href, kind: "phone" };
    }
    if (!link) continue;
    push(text.slice(at, start));
    out.push(link);
    at = start + shown.length;
  }
  push(text.slice(at));
  return out;
}

/** The first web address in `text`, as a link target: the one a preview is made for. */
export function firstWebLink(text: string): string | null {
  for (const segment of linkify(text)) {
    if (segment.type === "link" && segment.kind === "web") return segment.href;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The preview a message carries
// ---------------------------------------------------------------------------

export const PREVIEW_LIMITS = { url: 2048, title: 200, description: 400, site: 80 } as const;

/** A link's preview, inside the encrypted text payload. */
export interface LinkPreview {
  /** The address the preview is of: http(s). */
  url: string;
  title: string;
  description?: string;
  site?: string;
  /** A small JPEG or WebP, base64, at most 16 KiB: the same rule as a photo's thumbnail. */
  image?: string;
}

// Control and direction-override characters are what must not be shown.
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function line(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(UNSHOWABLE, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/**
 * A well-formed preview, or undefined. Whoever sent it may have written
 * anything in it, so: the address must be a plain http(s) one, the texts
 * become single lines of capped length, and a picture that is not a small
 * JPEG or WebP is dropped. A bad preview never costs the message.
 */
export function validateLinkPreview(value: unknown): LinkPreview | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  if (typeof r.url !== "string" || r.url.length > PREVIEW_LIMITS.url) return undefined;
  const url = safeWebHref(r.url);
  const title = line(r.title, PREVIEW_LIMITS.title);
  if (!url || /^www\./i.test(r.url) || !title) return undefined;
  const description = line(r.description, PREVIEW_LIMITS.description);
  const site = line(r.site, PREVIEW_LIMITS.site);
  const image = typeof r.image === "string" && isThumbnail(r.image) ? r.image : undefined;
  return { url, title, ...(description ? { description } : {}), ...(site ? { site } : {}), ...(image ? { image } : {}) };
}

/** The host to show on a card, without "www.". */
export function previewHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const PREF = "up.link-previews";

/**
 * Whether this device makes link previews (Settings, Privacy). Off until
 * turned on: making one sends the address to Up's server and fetches the
 * page before the message is sent, which a person should choose.
 */
export function readLinkPreviewsPref(userId: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): boolean {
  try {
    return storage?.getItem(`${PREF}.${userId}`) === "on";
  } catch {
    return false;
  }
}

export function writeLinkPreviewsPref(userId: string, on: boolean, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(`${PREF}.${userId}`, on ? "on" : "off");
  } catch {
    /* not remembered */
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The site name to show beside the link's real host, or undefined. The name
 * comes from whoever sent the message, so one that reads as a host name and
 * is not this link's host ("paypal.com" on a link to somewhere else) is not
 * shown: the real host, which the device works out from the address itself,
 * is what the card says.
 */
export function shownSite(preview: Pick<LinkPreview, "site" | "url">): string | undefined {
  const site = preview.site?.trim();
  if (!site) return undefined;
  const host = previewHost(preview.url);
  const plain = site.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/.]+$/, "");
  if (plain === host.toLowerCase()) return undefined; // the same thing twice
  // Anything shaped like a host name, an address or a web address is a claim about where the link goes.
  if (/^[^\s/]+\.[a-z0-9-]{2,}(?:[/:].*)?$/i.test(plain) || /[/:@]/.test(site)) return undefined;
  return site;
}

/** The most pixels a page's picture may have to be decoded for its thumbnail (a 2 MiB file can declare far more). */
export const MAX_PREVIEW_PIXELS = 24_000_000;

/**
 * The width and height an image file declares in its header (PNG, JPEG, GIF,
 * WebP), without decoding it, or null when they cannot be read. A picture
 * from somewhere else is measured this way before the browser is asked to
 * decode it: a small file can declare a size that takes gigabytes to open.
 */
export function declaredImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const b = bytes;
  const u16 = (at: number) => (b[at]! << 8) | b[at + 1]!;
  const u16le = (at: number) => b[at]! | (b[at + 1]! << 8);
  const u24le = (at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
  const u32 = (at: number) => b[at]! * 0x1000000 + ((b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!);
  const ascii = (at: number, text: string) => at + text.length <= b.length && [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));
  // PNG: signature, then IHDR with width and height.
  if (b.length >= 24 && b[0] === 0x89 && ascii(1, "PNG") && ascii(12, "IHDR")) return { width: u32(16), height: u32(20) };
  // GIF: logical screen size.
  if (b.length >= 10 && (ascii(0, "GIF87a") || ascii(0, "GIF89a"))) return { width: u16le(6), height: u16le(8) };
  // WebP: lossy (VP8 ), lossless (VP8L) or extended (VP8X).
  if (b.length >= 30 && ascii(0, "RIFF") && ascii(8, "WEBP")) {
    if (ascii(12, "VP8X")) return { width: u24le(24) + 1, height: u24le(27) + 1 };
    if (ascii(12, "VP8L") && b[20] === 0x2f) {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! * 0x1000000);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (ascii(12, "VP8 ") && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    return null;
  }
  // JPEG: walk the segments to the frame header.
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      // Frame headers: SOF0..SOF15, except the three that are not (DHT, JPG, DAC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: u16(at + 7), height: u16(at + 5) };
      if (marker === 0xd9 || marker === 0xda) return null;
      const length = u16(at + 2);
      if (length < 2) return null;
      at += 2 + length;
    }
    return null;
  }
  return null;
}

/** Whether a page's picture is small enough, by what it declares, to be decoded for a thumbnail. Unknown is no. */
export function previewImageDecodable(bytes: Uint8Array): boolean {
  const size = declaredImageSize(bytes);
  return size !== null && size.width > 0 && size.height > 0 && size.width * size.height <= MAX_PREVIEW_PIXELS;
}
