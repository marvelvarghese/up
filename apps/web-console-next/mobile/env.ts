/**
 * The mobile build has no Node `process`. A few shared modules read
 * `process.env.NEXT_PUBLIC_*` behind a `typeof process` guard; Vite's
 * `define` replaces the reads, and this gives the guard something to find.
 * Imported first by main.tsx, so it runs before any of them.
 */
declare const __UP_MOBILE_ENV__: Record<string, string>;

const scope = globalThis as unknown as { process?: { env: Record<string, string | undefined> } };
if (!scope.process) scope.process = { env: { ...__UP_MOBILE_ENV__ } };

export {};
