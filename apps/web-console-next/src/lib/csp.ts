/**
 * The Content-Security-Policy every page is served with (up-hardening HD-1).
 *
 * SCRIPTS: only this origin's files and the inline scripts this request was
 * rendered with, each carrying a nonce made fresh for the request
 * (`'nonce-…' 'strict-dynamic'`). No `'unsafe-inline'`, no `'unsafe-eval'`.
 * `'wasm-unsafe-eval'` lets the crypto Worker compile libsignal's
 * WebAssembly; it allows no JavaScript eval.
 *
 * STYLES: stylesheets and `<style>` elements need this origin or the nonce.
 * Style ATTRIBUTES (`style="…"` in server-rendered HTML: a bubble's sender
 * colour, an image box's size) are allowed with `style-src-attr
 * 'unsafe-inline'`. They cannot run code; refusing them would leave the first
 * paint unstyled, since React does not re-apply attributes when it hydrates.
 * This is the one `'unsafe-inline'` in the policy, recorded as a departure.
 *
 * CONNECTIONS: this origin and the API edge of each environment, over HTTPS
 * and WebSocket. Images, audio and downloads come from `blob:` (decrypted
 * photos and attachments) and `data:` (QR codes). Nothing may frame Up.
 *
 * Pure: no Next import, so the policy can be tested and the middleware stays small.
 */

export interface CspInput {
  /** Base64 nonce for this response: at least 128 random bits. */
  nonce: string;
  /** `https://…` origins of the API edge this deploy may call. */
  apiOrigins: string[];
  /** Development builds need eval for React Refresh; never set in a deployed build. */
  dev?: boolean;
  /** The page was served over HTTPS: only then are plain-HTTP loads upgraded. */
  https?: boolean;
}

export function buildCsp({ nonce, apiOrigins, dev = false, https = true }: CspInput): string {
  if (!/^[A-Za-z0-9+/=_-]{16,}$/.test(nonce)) throw new Error("bad nonce");
  const api = apiOrigins.filter((o) => /^https:\/\/[a-z0-9.-]+$/i.test(o));
  const sockets = api.map((o) => o.replace(/^https:/, "wss:"));
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", `'nonce-${nonce}'`],
    "style-src-attr": ["'unsafe-inline'"],
    "img-src": ["'self'", "blob:", "data:"],
    "media-src": ["'self'", "blob:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...api, ...sockets],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "frame-src": ["'none'"],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!dev && https) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

/** A fresh nonce: 128 random bits, base64. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** Headers every HTML response carries besides the policy. */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  // geolocation=(self): this origin may ask where the device is, to send a location the member chose to share (up-actions AC-8). No frame may.
  "Permissions-Policy": "camera=(self), geolocation=(self), microphone=(self), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};
