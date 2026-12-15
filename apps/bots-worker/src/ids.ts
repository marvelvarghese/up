// Ids and tokens (up-bots BT-2).

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function newBotId(): string {
  return crypto.randomUUID();
}

export function botPublicId(uuid: string): string {
  return `bot_${uuid.replace(/-/g, "")}`;
}

export function parseBotPublicId(publicId: string): string | null {
  const m = /^bot_([0-9a-f]{32})$/.exec(publicId);
  if (!m) return null;
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A bot's number, the token's public half: nine or ten digits, never starting with 0. */
export function newBotNumber(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return 100_000_000 + (buf[0]! % 4_000_000_000);
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** `<number>:<35 base62 characters>`, about 208 bits of secret, as Telegram's are shaped. */
export function newBotToken(number: number): string {
  const out: string[] = [];
  const buf = new Uint8Array(1);
  while (out.length < 35) {
    crypto.getRandomValues(buf);
    // 248 = 4 * 62: rejection keeps every character equally likely.
    if (buf[0]! < 248) out.push(BASE62[buf[0]! % 62]!);
  }
  return `${number}:${out.join("")}`;
}

export const BOT_TOKEN_RE = /^\d{9,10}:[0-9A-Za-z]{35}$/;

export async function sha256Hex(input: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))));
}

/** A photo's version: the first 16 hex characters of its bytes' SHA-256. */
export async function photoVersion(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))).slice(0, 16);
}
