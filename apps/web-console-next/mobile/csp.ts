/**
 * The Content-Security-Policy of the native app's bundle (up-mesh MS-2),
 * delivered in a <meta> tag because no server answers the app's pages.
 *
 * Same intent as the web's policy (src/lib/csp.ts, HD-1), with what a meta
 * policy and a bundle on disk change:
 *  - scripts: only the app's own files; no inline script at all, so no nonce
 *    and no hash are needed. `'wasm-unsafe-eval'` for libsignal's WebAssembly.
 *  - styles: the app's files, plus run-time <style> elements that carry the
 *    build's style nonce (the dialogs' scroll lock).
 *  - `frame-ancestors` cannot be set from a meta tag; a native WebView is not
 *    frameable by other origins anyway.
 */
export interface MobileCspInput {
  apiOrigins: string[];
  styleNonce: string;
}

export function mobileCsp({ apiOrigins, styleNonce }: MobileCspInput): string {
  const api = apiOrigins.filter((o) => /^https:\/\/[a-z0-9.-]+$/i.test(o));
  const sockets = api.map((o) => o.replace(/^https:/, "wss:"));
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'wasm-unsafe-eval'"],
    "style-src": ["'self'", `'nonce-${styleNonce}'`],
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
    "frame-src": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}
