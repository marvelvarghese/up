/**
 * End-to-end encrypted device linking (up-messenger UP4).
 *
 * A new browser generates an ephemeral ECDH P-256 key pair and posts its
 * public key to obtain an 8-character code (`XXXX-XXXX`). An already-signed-in
 * device fetches the link, generates its own ephemeral P-256 key pair, derives
 * an AES-256-GCM wrapping key via ECDH + HKDF-SHA-256 bound to the workspace,
 * user, and code, wraps the account's serialized libsignal IdentityKeyPair,
 * and posts only the ciphertext. The server never sees the identity private key.
 */

import { fromBase64, toBase64 } from "./base64";

const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;
const LINK_PREFIX = "up-link:v1:";

export interface EphemeralLinkKeyPair {
  privateKey: CryptoKey;
  /** 65-byte uncompressed P-256 public key, standard base64. */
  publicKeyBase64: string;
}

/** Generate a fresh ephemeral ECDH P-256 key pair for one linking attempt. */
export async function generateLinkKeyPair(): Promise<EphemeralLinkKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKeyBase64: toBase64(raw) };
}

async function deriveWrappingKey(
  privateKey: CryptoKey,
  peerPublicKeyBase64: string,
  orgId: string,
  userId: string,
  code: string,
): Promise<CryptoKey> {
  const peerRaw = fromBase64(peerPublicKeyBase64);
  const peerPublic = await crypto.subtle.importKey(
    "raw",
    peerRaw as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits({ name: "ECDH", public: peerPublic }, privateKey, 256);
  const hkdfBase = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const enc = new TextEncoder();
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode("up-device-link-salt:v1") as BufferSource,
      info: enc.encode(`up-device-link:v1:${orgId}:${userId}:${code}`) as BufferSource,
    },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Wrap a serialized libsignal IdentityKeyPair for the linking browser. */
export async function wrapIdentityForLink(options: {
  identityKeyPair: Uint8Array;
  peerPublicKeyBase64: string;
  orgId: string;
  userId: string;
  code: string;
}): Promise<{ approverEphemeralPublicKey: string; wrappedIdentity: string }> {
  const approver = await generateLinkKeyPair();
  const key = await deriveWrappingKey(
    approver.privateKey,
    options.peerPublicKeyBase64,
    options.orgId,
    options.userId,
    options.code,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`up-device-link:v1:${options.code}`);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad as BufferSource },
      key,
      options.identityKeyPair as BufferSource,
    ),
  );
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return {
    approverEphemeralPublicKey: approver.publicKeyBase64,
    wrappedIdentity: toBase64(combined),
  };
}

/** Unwrap the serialized libsignal IdentityKeyPair on the linking browser. */
export async function unwrapIdentityFromLink(options: {
  privateKey: CryptoKey;
  approverPublicKeyBase64: string;
  wrappedIdentityBase64: string;
  orgId: string;
  userId: string;
  code: string;
}): Promise<Uint8Array> {
  const key = await deriveWrappingKey(
    options.privateKey,
    options.approverPublicKeyBase64,
    options.orgId,
    options.userId,
    options.code,
  );
  const combined = fromBase64(options.wrappedIdentityBase64);
  if (combined.length < 28) throw new Error("Invalid wrapped identity payload.");
  const iv = combined.subarray(0, 12);
  const ct = combined.subarray(12);
  const aad = new TextEncoder().encode(`up-device-link:v1:${options.code}`);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource },
    key,
    ct as BufferSource,
  );
  return new Uint8Array(plaintext);
}

/** Format a linking code for the QR code payload. */
export function formatLinkQrPayload(code: string): string {
  return `${LINK_PREFIX}${code}`;
}

/** Parse a typed or scanned linking code (`up-link:v1:XXXX-XXXX`, `XXXX-XXXX`, or `XXXXXXXX`). */
export function parseLinkCodeInput(raw: string): string | null {
  const trimmed = raw.trim();
  const body = trimmed.toLowerCase().startsWith(LINK_PREFIX) ? trimmed.slice(LINK_PREFIX.length) : trimmed;
  const clean = body.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length !== 8) return null;
  const formatted = `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return CODE_RE.test(formatted) ? formatted : null;
}
