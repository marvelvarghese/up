/**
 * Status (up-messenger UP7): updates that last 24 hours, END-TO-END ENCRYPTED.
 *
 * An item is a text on a background colour, or one image with an optional
 * caption. The author's browser seals it under a FRESH random AES-256-GCM key
 * (WebCrypto), posts only the ciphertext (`POST …/status`), and sends the key
 * to every other member's devices, and to its own other devices, as a
 * `status-key` envelope through the ordinary pairwise message path
 * (messenger.ts). The server never sees a key, a kind, a caption or a colour.
 *
 * Sealed item: 12-byte IV || AES-GCM(key, padded JSON), with the status
 * format's name as additional data. Padded like the wire format, to a
 * multiple of 256 bytes, so a short text's length says little.
 *
 * Seen state is local; "viewed by" travels back to the author as a
 * `status-view` envelope. Nothing here logs, and nothing imports React.
 */

import { t } from "../i18n";
import type { StatusItemSummary } from "@saas/contracts/messaging";
import { fromBase64, toBase64 } from "./base64";
import type { StatusRecord } from "./message-store";
import { isSkippedStatus } from "./groups/status-audience";

export const STATUS_FORMAT = "up-status:v1";
/** The image inside an item, encoded: at most 512 KiB (the server allows 700 KiB of ciphertext). */
export const STATUS_IMAGE_MAX_BYTES = 512 * 1024;
export const STATUS_TEXT_MAX = 700;
export const STATUS_CAPTION_MAX = 700;
/** How long a text item shows before the viewer moves on. Images: the same. */
export const STATUS_TEXT_MS = 5000;
export const STATUS_IMAGE_MS = 6000;
const PAD = 256;

/** The backgrounds a text Status may have: Up's own palette, white text on each. */
export const STATUS_COLOURS = ["#4f46e5", "#0f766e", "#b45309", "#be123c", "#7c3aed", "#0369a1", "#374151", "#15803d"] as const;

export type StatusContent =
  | { type: "text"; text: string; background: string }
  | { type: "image"; mime: "image/webp" | "image/jpeg"; data: string; width: number; height: number; caption?: string };

export class StatusFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatusFormatError";
  }
}

const aad = () => new TextEncoder().encode(STATUS_FORMAT) as BufferSource;

function pad(json: Uint8Array): Uint8Array {
  const length = Math.ceil((json.length + 1) / PAD) * PAD;
  const out = new Uint8Array(length);
  out.set(json);
  out[json.length] = 0x80;
  return out;
}

function unpad(bytes: Uint8Array): Uint8Array {
  let end = bytes.length - 1;
  while (end >= 0 && bytes[end] === 0) end--;
  if (end < 0 || bytes[end] !== 0x80) throw new StatusFormatError("not padded");
  return bytes.subarray(0, end);
}

/** Check an item's shape: what a sender may send and what a receiver accepts. */
export function validateStatusContent(value: unknown): StatusContent {
  if (!value || typeof value !== "object") throw new StatusFormatError("not an object");
  const r = value as Record<string, unknown>;
  if (r.type === "text") {
    if (typeof r.text !== "string" || !r.text.trim() || r.text.length > STATUS_TEXT_MAX) throw new StatusFormatError("bad text");
    if (typeof r.background !== "string" || !/^#[0-9a-f]{6}$/i.test(r.background)) throw new StatusFormatError("bad colour");
    return { type: "text", text: r.text, background: r.background };
  }
  if (r.type === "image") {
    if (r.mime !== "image/webp" && r.mime !== "image/jpeg") throw new StatusFormatError("bad image type");
    if (typeof r.data !== "string" || r.data.length === 0 || r.data.length > Math.ceil(STATUS_IMAGE_MAX_BYTES / 3) * 4) {
      throw new StatusFormatError("bad image");
    }
    const width = Number(r.width);
    const height = Number(r.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
      throw new StatusFormatError("bad size");
    }
    const caption = typeof r.caption === "string" && r.caption.trim() ? r.caption.slice(0, STATUS_CAPTION_MAX) : undefined;
    return { type: "image", mime: r.mime, data: r.data, width, height, ...(caption ? { caption } : {}) };
  }
  throw new StatusFormatError("bad type");
}

/** Seal an item under a fresh key. Returns the ciphertext to post and the raw key to send. */
export async function encryptStatus(content: StatusContent): Promise<{ ciphertext: Uint8Array; key: Uint8Array }> {
  const checked = validateStatusContent(content);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, ["encrypt"]);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad() },
    cryptoKey,
    pad(new TextEncoder().encode(JSON.stringify({ v: 1, ...checked }))) as BufferSource,
  );
  const ciphertext = new Uint8Array(12 + sealed.byteLength);
  ciphertext.set(iv);
  ciphertext.set(new Uint8Array(sealed), 12);
  return { ciphertext, key };
}

/** Open an item. Throws for a wrong key, tampering, or a shape this client does not read. */
export async function decryptStatus(ciphertext: Uint8Array, key: Uint8Array): Promise<StatusContent> {
  if (key.length !== 32 || ciphertext.length < 12 + 16) throw new StatusFormatError("bad input");
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, ["decrypt"]);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ciphertext.subarray(0, 12) as BufferSource, additionalData: aad() },
      cryptoKey,
      ciphertext.subarray(12) as BufferSource,
    );
  } catch {
    throw new StatusFormatError("does not open");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unpad(new Uint8Array(plaintext))));
  } catch {
    throw new StatusFormatError("not JSON");
  }
  if (!value || typeof value !== "object" || (value as { v?: unknown }).v !== 1) throw new StatusFormatError("unsupported version");
  return validateStatusContent(value);
}

export const statusKeyToBase64 = (key: Uint8Array): string => toBase64(key);
export const statusKeyFromBase64 = (key: string): Uint8Array => fromBase64(key);

// ---------------------------------------------------------------------------
// The Status tab's model
// ---------------------------------------------------------------------------

/** One item as the tab shows it: the server's summary and, when this device has it, the key. */
export interface StatusEntry {
  id: string;
  authorUserId: string;
  createdAt: string;
  expiresAt: string;
  /** Null: the key has not arrived ("Waiting for this update"). */
  record: StatusRecord | null;
  seen: boolean;
}

export interface StatusAuthor {
  userId: string;
  /** Oldest first: the order the viewer plays them in. */
  items: StatusEntry[];
  /** The newest item's time. */
  latestAt: string;
  unseen: number;
}

export interface StatusBoard {
  mine: StatusEntry[];
  /** Authors with something unseen, newest first. */
  recent: StatusAuthor[];
  /** Authors whose every item is seen, newest first. */
  viewed: StatusAuthor[];
}

export function isLive(item: { expiresAt: string }, now: number): boolean {
  const at = Date.parse(item.expiresAt);
  return Number.isFinite(at) && at > now;
}

/**
 * Combine the server's live list with the keys this device holds. Expired
 * items vanish by their own `expiresAt` even if the server still listed them.
 * One's own items that the server no longer lists (deleted elsewhere) go too.
 */
export function buildStatusBoard(
  items: readonly StatusItemSummary[],
  records: readonly StatusRecord[],
  options: { selfId: string; now: number },
): StatusBoard {
  const keys = new Map(records.map((record) => [record.id, record]));
  const mine: StatusEntry[] = [];
  const byAuthor = new Map<string, StatusEntry[]>();
  for (const item of items) {
    if (!isLive(item, options.now)) continue;
    const record = keys.get(item.id) ?? null;
    // up-groups GR-5: its author left this member out of the audience.
    if (isSkippedStatus(record, item.authorUserId)) continue;
    const entry: StatusEntry = {
      id: item.id,
      authorUserId: item.authorUserId,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      record,
      seen: item.authorUserId === options.selfId || Boolean(record?.seen),
    };
    if (item.authorUserId === options.selfId) {
      mine.push(entry);
      continue;
    }
    const list = byAuthor.get(item.authorUserId) ?? [];
    list.push(entry);
    byAuthor.set(item.authorUserId, list);
  }
  const byTime = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1;
  mine.sort(byTime);
  const authors: StatusAuthor[] = [...byAuthor].map(([userId, list]) => {
    list.sort(byTime);
    return { userId, items: list, latestAt: list[list.length - 1]!.createdAt, unseen: list.filter((entry) => !entry.seen).length };
  });
  authors.sort((a, b) => (a.latestAt < b.latestAt ? 1 : a.latestAt > b.latestAt ? -1 : 0));
  return { mine, recent: authors.filter((a) => a.unseen > 0), viewed: authors.filter((a) => a.unseen === 0) };
}

/** Where the viewer starts for an author: the first unseen item, else the first. */
export function firstUnseenIndex(items: readonly StatusEntry[]): number {
  const index = items.findIndex((entry) => !entry.seen);
  return index === -1 ? 0 : index;
}

/** Records to delete: expired ones (a minute's grace for clocks). */
export function expiredRecords(records: readonly StatusRecord[], now: number): string[] {
  return records.filter((record) => !isLive(record, now - 60_000)).map((record) => record.id);
}

/**
 * The ring around an avatar: one arc per item with a small gap, as SVG
 * stroke-dasharray parameters for a circle of circumference `c`.
 */
export function ringSegments(count: number, circumference: number): { length: number; offset: number }[] {
  if (count <= 0) return [];
  if (count === 1) return [{ length: circumference, offset: 0 }];
  const gap = Math.min(circumference * 0.04, (circumference / count) * 0.3);
  const length = circumference / count - gap;
  return Array.from({ length: count }, (_, i) => ({ length, offset: (circumference / count) * i + gap / 2 }));
}

/** "Just now", "12 minutes ago", "3 hours ago", "Yesterday" — as WhatsApp words Status times. */
export function statusTimeAgo(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return t("status.justNow");
  if (minutes < 60) return t("status.minutesAgo", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("status.hoursAgo", { hours });
  return t("status.yesterday");
}

/** "Disappears in 23 h" / "in 40 min". */
export function expiresIn(iso: string, now: number): string {
  const minutes = Math.max(0, Math.ceil((Date.parse(iso) - now) / 60_000));
  if (minutes >= 60) return t("status.disappearsInH", { hours: Math.floor(minutes / 60) });
  return t("status.disappearsInMin", { minutes });
}

/**
 * The font size a text Status is shown at: big for a few words, smaller as
 * the text grows, so it fills the card without overflowing. In px for a
 * card about 360 px wide; the viewer scales it.
 */
export function statusFontSize(text: string): number {
  const length = text.trim().length;
  if (length <= 20) return 40;
  if (length <= 60) return 32;
  if (length <= 120) return 26;
  if (length <= 250) return 21;
  return 17;
}
