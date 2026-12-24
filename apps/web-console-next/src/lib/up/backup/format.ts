/**
 * The `.upbackup` file (up-backup BK-2, design §2): a person's chat history,
 * encrypted with a key only they hold.
 *
 *   "UPBK" | version u8 (1) | kdf u8 (1 = PBKDF2-SHA-256, 0 = a raw key) |
 *   iterations u32 BE | salt (16 bytes)
 *   then sealed units, each: length u32 BE | IV (12) | AES-256-GCM ciphertext
 *     unit 0      the header (JSON)
 *     units 1..n  the records, newline-delimited JSON, about 1 MiB each
 *     unit n+1    the end: "UPND" | n u32 BE | a summary (JSON)
 *
 * Every unit's additional data is "UPBK" | version | its index (u32 BE), so
 * units can't be reordered, dropped or spliced from another backup, and the
 * end unit makes a cut-off file detectable. A backup holds history, never
 * device keys: restoring it shows what was readable, and the new device joins
 * chats as a new device.
 */
import { t } from "../../i18n";

export const BACKUP_MAGIC = "UPBK";
export const BACKUP_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;
const CHUNK_BYTES = 1024 * 1024;
const END_MARK = "UPND";

export interface BackupHeader {
  /** The account the history belongs to: a restore refuses another account's. */
  userId: string;
  createdAt: string;
  app: "up";
  /** True when the photos and files travel in the file too (up-media MD-7). */
  includesAttachments: boolean;
}

export interface BackupSummary {
  conversations: number;
  messages: number;
  /** Photos, videos, voice notes and files written whole (up-media MD-7). Absent in a backup without them. */
  attachments?: number;
}

/**
 * One piece of an attachment (up-media MD-7). The bytes are the attachment's
 * CIPHERTEXT, exactly as the server (and this device) holds it: the key that
 * opens it is in its message, in the same backup. A large one is cut into
 * parts, in order, so no unit of the file is much over a megabyte.
 */
export interface AttachmentPart {
  /** The attachment's id, as its message names it. */
  id: string;
  /** 0-based. */
  part: number;
  of: number;
  /** Standard base64. */
  bytes: string;
}

/**
 * One line of the backup: a conversation or a message, as the message store
 * keeps it, or a piece of an attachment. A reader that does not know a kind
 * of line skips it.
 */
export type BackupRecord =
  | { t: "conversation"; v: Record<string, unknown> }
  | { t: "message"; v: Record<string, unknown> }
  /** `v` is an `AttachmentPart`; typed loosely like the others, because it is whatever the file held until it is checked. */
  | { t: "attachment"; v: Record<string, unknown> };

export class BackupError extends Error {
  constructor(
    readonly reason: "not_a_backup" | "wrong_passphrase" | "damaged" | "cut_off" | "newer_version",
    message: string,
  ) {
    super(message);
  }
}

const te = new TextEncoder();
const td = new TextDecoder();

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.length, 0)));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function additionalData(index: number): Uint8Array<ArrayBuffer> {
  return concat([te.encode(BACKUP_MAGIC), new Uint8Array([BACKUP_VERSION]), u32(index)]);
}

export async function passphraseKey(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: concat([salt]), iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function rawKey(bytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", concat([bytes]), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(key: CryptoKey, index: number, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(index) }, key, concat([plaintext])),
  );
  return concat([u32(iv.length + sealed.length), iv, sealed]);
}

/** The fixed start of a backup: magic, version, how the key is made, the salt. */
export function preamble(kdf: "pbkdf2" | "raw", salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Uint8Array {
  return concat([
    te.encode(BACKUP_MAGIC),
    new Uint8Array([BACKUP_VERSION, kdf === "pbkdf2" ? 1 : 0]),
    u32(kdf === "pbkdf2" ? iterations : 0),
    salt,
  ]);
}

/**
 * Writes a backup: the preamble and header first, then the records in units of
 * about 1 MiB as they come, then the end. Each piece is handed to `out` as it
 * is ready, so a large history is never held whole.
 */
export async function writeBackup(
  options: { key: CryptoKey; kdf: "pbkdf2" | "raw"; salt: Uint8Array; iterations?: number; header: BackupHeader },
  records: AsyncIterable<BackupRecord>,
  out: (piece: Uint8Array) => void | Promise<void>,
): Promise<BackupSummary> {
  await out(preamble(options.kdf, options.salt, options.iterations));
  await out(await seal(options.key, 0, te.encode(JSON.stringify(options.header))));
  const summary: BackupSummary = { conversations: 0, messages: 0 };
  let index = 1;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const flush = async () => {
    if (pendingBytes === 0) return;
    await out(await seal(options.key, index++, concat(pending)));
    pending = [];
    pendingBytes = 0;
  };
  for await (const record of records) {
    if (record.t === "conversation") summary.conversations++;
    else if (record.t === "message") summary.messages++;
    else if (record.v.part === 0) summary.attachments = (summary.attachments ?? 0) + 1;
    const line = te.encode(`${JSON.stringify(record)}\n`);
    pending.push(line);
    pendingBytes += line.length;
    if (pendingBytes >= CHUNK_BYTES) await flush();
  }
  await flush();
  await out(await seal(options.key, index, concat([te.encode(END_MARK), u32(index - 1), te.encode(JSON.stringify(summary))])));
  return summary;
}

/** What the preamble says: how to make the key. */
export function readPreamble(bytes: Uint8Array): { kdf: "pbkdf2" | "raw"; iterations: number; salt: Uint8Array; offset: number } {
  if (bytes.length < 26 || td.decode(bytes.subarray(0, 4)) !== BACKUP_MAGIC) {
    throw new BackupError("not_a_backup", t("backup.thisIsntAnUpBackupFile"));
  }
  if (bytes[4] !== BACKUP_VERSION) throw new BackupError("newer_version", t("backup.thisBackupIsFromANewer"));
  const kdf = bytes[5] === 1 ? "pbkdf2" : "raw";
  const iterations = new DataView(bytes.buffer, bytes.byteOffset + 6, 4).getUint32(0);
  return { kdf, iterations, salt: bytes.slice(10, 26), offset: 26 };
}

/**
 * Reads a backup a unit at a time from a file (or any Blob), handing each
 * record to `onRecord` as it is opened, so a backup with photos in it never
 * has to be in memory whole (up-media MD-7). `onHeader` is told first and may
 * throw to stop (another account's backup).
 *
 * A wrong passphrase fails at the header, before any record. A damaged,
 * reordered or cut-off file fails when the damage is reached: records before
 * it have been handed over by then, so a caller that must not keep half a
 * backup holds what it was given until this resolves.
 */
export async function readBackupStream(
  source: Blob,
  key: CryptoKey,
  onRecord: (record: BackupRecord) => void | Promise<void>,
  onHeader?: (header: BackupHeader) => void | Promise<void>,
): Promise<{ header: BackupHeader; summary: BackupSummary }> {
  const read = async (from: number, length: number) => new Uint8Array(await source.slice(from, from + length).arrayBuffer());
  const { offset: start } = readPreamble(await read(0, 26));
  let offset = start;
  const cutOff = () => new BackupError("cut_off", t("backup.thisBackupIsIncompleteTheFile"));
  const next = async (index: number, wrongKeyReason: "wrong_passphrase" | "damaged"): Promise<Uint8Array> => {
    if (offset + 4 > source.size) throw cutOff();
    const length = new DataView((await read(offset, 4)).buffer).getUint32(0);
    offset += 4;
    if (length < 28 || offset + length > source.size) throw cutOff();
    const unit = await read(offset, length);
    offset += length;
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv: unit.slice(0, 12), additionalData: additionalData(index) }, key, unit.slice(12)),
      );
    } catch {
      throw wrongKeyReason === "wrong_passphrase"
        ? new BackupError("wrong_passphrase", t("backup.thatPassphraseDoesntOpenThisBackup"))
        : new BackupError("damaged", t("backup.thisBackupIsDamaged"));
    }
  };
  const header = JSON.parse(td.decode(await next(0, "wrong_passphrase"))) as BackupHeader;
  await onHeader?.(header);
  for (let index = 1; ; index++) {
    const plain = await next(index, "damaged");
    if (plain.length >= 8 && td.decode(plain.subarray(0, 4)) === END_MARK) {
      const count = new DataView(plain.buffer, plain.byteOffset + 4, 4).getUint32(0);
      if (count !== index - 1) throw new BackupError("damaged", t("backup.thisBackupIsDamaged"));
      if (offset !== source.size) throw new BackupError("damaged", t("backup.thisBackupIsDamaged"));
      return { header, summary: JSON.parse(td.decode(plain.subarray(8))) as BackupSummary };
    }
    for (const line of td.decode(plain).split("\n")) {
      if (!line) continue;
      const parsed = JSON.parse(line) as BackupRecord;
      if ((parsed.t === "conversation" || parsed.t === "message" || parsed.t === "attachment") && parsed.v && typeof parsed.v === "object") {
        await onRecord(parsed);
      }
    }
  }
}

/**
 * Reads a whole backup held in memory: the header, every conversation and
 * message in order, and the summary. Nothing is returned from a damaged or
 * cut-off file. Attachment pieces are passed over: this is for a history
 * small enough to hold (the device-to-device transfer); a backup with photos
 * is read with `readBackupStream`.
 */
export async function readBackup(
  bytes: Uint8Array,
  key: CryptoKey,
): Promise<{ header: BackupHeader; records: BackupRecord[]; summary: BackupSummary }> {
  const records: BackupRecord[] = [];
  const { header, summary } = await readBackupStream(new Blob([concat([bytes])]), key, (record) => {
    if (record.t !== "attachment") records.push(record);
  });
  return { header, records, summary };
}

/** A passphrase to suggest: five words, about 55 bits. */
export function suggestPassphrase(words: readonly string[] = WORDS): string {
  const picks = new Uint32Array(5);
  crypto.getRandomValues(picks);
  return [...picks].map((n) => words[n % words.length]).join("-");
}

/** 2,048 two-syllable words, made from syllables so the list stays short in the bundle: 11 bits each. */
const SYLLABLES = ["ba", "be", "bi", "bo", "bu", "da", "de", "di", "do", "du", "fa", "fe", "fi", "fo", "fu", "ga", "ge", "gi", "go", "gu", "ka", "ke", "ki", "ko", "ku", "la", "le", "li", "lo", "lu", "ma", "me", "mi", "mo", "mu", "na", "ne", "ni", "no", "nu", "pa", "pe", "pi", "po", "pu", "ra", "re", "ri", "ro", "ru", "sa", "se", "si", "so", "su", "ta", "te", "ti", "to", "tu", "va", "ve", "vi", "vo"];
export const WORDS: readonly string[] = (() => {
  const out: string[] = [];
  for (let i = 0; i < 64; i++) for (let j = 0; j < 32; j++) out.push(`${SYLLABLES[i]}${SYLLABLES[j]}${SYLLABLES[(i * 7 + j) % 64]}`);
  return out;
})();
