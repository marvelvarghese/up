/**
 * A Web Push message with a payload (RFC 8291, content encoding `aes128gcm`,
 * RFC 8188), for the one push that carries one (up-calls CL-4: a call).
 *
 * Why a payload at all: every other push from Up is empty, and a browser's
 * service worker cannot tell an empty push that means "someone is calling"
 * from one that means "you have a message". The payload says only that:
 * `{"up":"call"}`. It names nobody and no conversation, and it is encrypted
 * to the browser's own subscription keys, so the push service that carries
 * it cannot read even that.
 *
 *   ecdh    = ECDH(sender's fresh key, the subscription's p256dh)
 *   ikm     = HKDF(salt = the subscription's auth secret, ecdh,
 *                  "WebPush: info" 0x00 || p256dh || sender's public key, 32)
 *   cek     = HKDF(salt, ikm, "Content-Encoding: aes128gcm" 0x00, 16)
 *   nonce   = HKDF(salt, ikm, "Content-Encoding: nonce" 0x00, 12)
 *   body    = salt(16) || record size(4) || 65 || sender's public key(65)
 *             || AES-128-GCM(cek, nonce, payload || 0x02)
 *
 * WebCrypto only. The fresh key and the salt can be supplied, which is how
 * the test reproduces the RFC's own example byte for byte.
 */

const enc = new TextEncoder();

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, part) => n + part.length, 0)));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

export interface WebPushKeys {
  /** The subscription's public key: base64url of 65 bytes (uncompressed P-256). */
  p256dh: string;
  /** The subscription's authentication secret: base64url of 16 bytes. */
  auth: string;
}

export interface WebPushSeed {
  /** The sender's key pair for this one message. Default: a fresh one. */
  keyPair?: CryptoKeyPair;
  /** 16 bytes. Default: random. */
  salt?: Uint8Array<ArrayBuffer>;
}

/** The record size written in the header. One record always holds Up's whole payload. */
const RECORD_SIZE = 4096;
/** A payload larger than this would need more than one record; Up never sends one. */
export const MAX_WEB_PUSH_PAYLOAD_BYTES = 3_000;

/** The HTTP body of an `aes128gcm` push carrying `payload`. Throws when the subscription's keys are not usable. */
export async function encryptWebPushPayload(payload: Uint8Array, keys: WebPushKeys, seed: WebPushSeed = {}): Promise<Uint8Array<ArrayBuffer>> {
  if (payload.length > MAX_WEB_PUSH_PAYLOAD_BYTES) throw new Error("payload too large for one record");
  const uaPublic = fromBase64Url(keys.p256dh);
  const authSecret = fromBase64Url(keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) throw new Error("bad subscription keys");

  const pair = seed.keyPair ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const salt = seed.salt ?? crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  if (salt.length !== 16) throw new Error("bad salt");

  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // The Workers types spell this member `$public`; the runtime, like every WebCrypto, reads `public`.
  const derive = { name: "ECDH", public: uaKey } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0];
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits(derive, pair.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, concat(enc.encode("Content-Encoding: aes128gcm\0")), 16);
  const nonce = await hkdf(salt, ikm, concat(enc.encode("Content-Encoding: nonce\0")), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 ends the last (here: only) record; no padding follows it.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, Uint8Array.of(0x02))));

  const size = new Uint8Array(new ArrayBuffer(4));
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, size, Uint8Array.of(asPublic.length), asPublic, sealed);
}
