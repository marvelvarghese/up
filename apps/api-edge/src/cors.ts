import type { Env } from "./env";
import { botStudioWorkersDevOrigin, consoleWorkersDevOrigin } from "./app-config";

// Deploy hostnames for `apps/web-console-next` (Next.js + opennextjs/cloudflare)
// under the cloudflare-workers-assets-turbo composition. Per-env naming via
// `${prefix}-${env}` so the cutover keeps a stable shape across environments.
// Identity values (subdomain, worker prefix) come from `./app-config`.
//
// Legacy `apps/web-console` (vanilla Vite, Pages) was decommissioned in Task 0083
// (custom-domain swing to web-console-next Workers). No CORS allowlist entry is
// needed for the now-orphaned Pages hostnames — they are not served by any
// current frontend.
const WORKERS_ORIGINS: Record<string, string> = {
  dev: consoleWorkersDevOrigin("dev"),
  stage: consoleWorkersDevOrigin("stage"),
  prod: consoleWorkersDevOrigin("prod"),
};

const LOCALHOST_RE = /^https?:\/\/localhost(:\d+)?$/;
const VITE_DEV_RE = /^https?:\/\/127\.0\.0\.1(:\d+)?$/;
// The native app (up-mesh MS-3): Capacitor serves the bundle from
// capacitor://localhost on iOS (Android's https://localhost is covered by
// LOCALHOST_RE). Every call still needs the member's bearer token.
const CAPACITOR_IOS_ORIGIN = "capacitor://localhost";

const ALLOWED_HEADERS = [
  "authorization",
  "content-type",
  "x-request-id",
  "traceparent",
  "idempotency-key",
  // Profile photos (UP7) answer a conditional request with 304.
  "if-none-match",
].join(", ");

const EXPOSED_HEADERS = [
  "x-request-id",
  // A profile photo's version (UP7).
  "etag",
].join(", ");

const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const MAX_AGE = "86400";

export function isAllowedOrigin(origin: string | null, env: Env): boolean {
  if (!origin) return false;

  if (LOCALHOST_RE.test(origin)) return true;
  if (VITE_DEV_RE.test(origin)) return true;
  if (origin === CAPACITOR_IOS_ORIGIN) return true;

  const environment = env.ENVIRONMENT;
  const customDomain = env.CONSOLE_CUSTOM_DOMAIN;

  if (environment === "stage" || environment === "prod") {
    if (customDomain && origin === `https://${customDomain}`) return true;
    if (origin === WORKERS_ORIGINS[environment]) return true;
    // Bot Studio (up-bots BT-5), the same environment's only.
    if (origin === botStudioWorkersDevOrigin(environment)) return true;
    return false;
  }

  if (customDomain && origin === `https://${customDomain}`) return true;
  for (const workerOrigin of Object.values(WORKERS_ORIGINS)) {
    if (origin === workerOrigin) return true;
  }
  for (const env of ["dev", "stage", "prod"]) {
    if (origin === botStudioWorkersDevOrigin(env)) return true;
  }

  return false;
}

export function handlePreflight(request: Request, env: Env): Response | null {
  if (request.method !== "OPTIONS") return null;

  const origin = request.headers.get("origin");
  if (!isAllowedOrigin(origin, env)) {
    return new Response(null, { status: 204 });
  }

  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": origin!,
      "access-control-allow-methods": ALLOWED_METHODS,
      "access-control-allow-headers": ALLOWED_HEADERS,
      "access-control-expose-headers": EXPOSED_HEADERS,
      "access-control-max-age": MAX_AGE,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    },
  });
}

export function applyCorsHeaders(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get("origin");
  if (!isAllowedOrigin(origin, env)) return response;

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin!);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-expose-headers", EXPOSED_HEADERS);
  headers.set("vary", "Origin");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
