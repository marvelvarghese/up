/**
 * The environment's mesh signing key (up-mesh MS-4, design §3).
 *
 * MESH_SIGNING_KEY holds base64 PKCS#8 of an Ed25519 private key. Credentials
 * and revocation lists are signed as the ASCII bytes of their base64url
 * payload, so a phone verifies exactly what it received and never
 * re-serialises JSON.
 */
import type { Env } from "./env.js";

export interface MeshSigner {
  keyId: string;
  /** base64 of the raw 32-byte public key. */
  publicKey: string;
  /** Sign `claims`: returns the base64url payload and signature. */
  sign(claims: object): Promise<{ payload: string; signature: string }>;
}

let cached: { secret: string; signer: Promise<MeshSigner | null> } | null = null;

export function isMeshConfigured(env: Env): boolean {
  return typeof env.MESH_SIGNING_KEY === "string" && env.MESH_SIGNING_KEY.trim().length > 0;
}

/** The signer for this environment, or null when no (valid) key is configured. */
export function meshSigner(env: Env): Promise<MeshSigner | null> {
  if (!isMeshConfigured(env)) return Promise.resolve(null);
  const secret = env.MESH_SIGNING_KEY!.trim();
  if (cached?.secret !== secret) cached = { secret, signer: loadSigner(secret) };
  return cached.signer;
}

async function loadSigner(secret: string): Promise<MeshSigner | null> {
  try {
    const pkcs8 = base64ToBytes(secret);
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
    const jwk = (await crypto.subtle.exportKey("jwk", privateKey)) as JsonWebKey;
    if (!jwk.x) return null;
    const raw = base64UrlToBytes(jwk.x);
    if (raw.length !== 32) return null;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    const keyId = `msk_${bytesToBase64Url(digest.slice(0, 9))}`;
    return {
      keyId,
      publicKey: bytesToBase64(raw),
      async sign(claims) {
        const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
        const signature = new Uint8Array(
          await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(payload)),
        );
        return { payload, signature: bytesToBase64Url(signature) };
      },
    };
  } catch {
    // A malformed secret is reported as "not configured": the routes answer
    // 503 and never echo anything about the value.
    return null;
  }
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normal = value.replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(normal + "=".repeat((4 - (normal.length % 4)) % 4));
}
