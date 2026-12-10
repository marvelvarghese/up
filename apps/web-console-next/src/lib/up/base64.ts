/**
 * Bytes to and from the standard, padded base64 (RFC 4648 §4) the messaging
 * API carries keys in. Dependency-free; `btoa`/`atob` exist in every browser
 * and in Node.
 */

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // In chunks: a Kyber key is 1569 bytes, and spreading a large array into
  // String.fromCharCode can overflow the argument limit.
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Lowercase hex, for showing a digest. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
