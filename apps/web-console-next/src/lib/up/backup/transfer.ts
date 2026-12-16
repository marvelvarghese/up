/**
 * Phone-to-phone transfer (up-backup BK-4). The new device opens a slot on
 * the server and shows a QR code holding the slot's id and a fresh key; the
 * old device reads it, seals its history under that key as a `.upbackup`
 * (kdf "raw") and puts it in the slot; the new device takes it once and
 * opens it. The key goes only through the QR code, never to the server.
 */

const PREFIX = "UPMOVE";
const CODE_RE = /^UPMOVE:(btr_[0-9a-f]{32}):([A-Za-z0-9_-]{43})$/;

export interface TransferCode {
  transferId: string;
  key: Uint8Array;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export function newTransferKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export function formatTransferCode(code: TransferCode): string {
  return `${PREFIX}:${code.transferId}:${toBase64Url(code.key)}`;
}

/** The code from a scan or a paste (spaces and line breaks forgiven), or null. */
export function parseTransferCode(raw: string): TransferCode | null {
  const match = raw.replace(/\s+/g, "").match(CODE_RE);
  if (!match) return null;
  const key = fromBase64Url(match[2]!);
  return key.length === 32 ? { transferId: match[1]!, key } : null;
}

interface Detector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}

/** A QR reader where the browser has one (Chrome on Android, recent Safari); null elsewhere: paste instead. */
export function qrDetector(): Detector | null {
  const Ctor = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  return Ctor ? new Ctor({ formats: ["qr_code"] }) : null;
}
