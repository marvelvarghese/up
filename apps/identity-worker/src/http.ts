import type { ErrorCode } from "@saas/contracts/errors";
import { shouldEmitTimingLog, type Timings } from "@saas/contracts/timing";

/** Attach a `Server-Timing` header (when phases exist) and emit a structured
 *  timing log line. PERF14b: the header is always set; the log line is sampled
 *  (always emit slow ≥1s, else 1-in-10) to bound Workers Logs ingestion cost.
 *  Returns the same response for chaining. */
export function withTimings(response: Response, requestId: string, route: string, timings: Timings): Response {
  const header = timings.header();
  if (header) response.headers.set("Server-Timing", header);
  const phases = timings.toJSON();
  if (shouldEmitTimingLog(phases)) {
    // eslint-disable-next-line no-console -- structured timing line for prod observability
    console.log(JSON.stringify({ level: "info", msg: "timing", route, requestId, phases }));
  }
  return response;
}

/**
 * Did this request arrive on a public Cloudflare hostname?
 *
 * This Worker trusts what its callers tell it: `x-actor-subject-id` on the
 * API-key routes, `x-internal-caller` on the internal ones. That is sound
 * only while every caller is another Worker of the fleet, reaching it over a
 * service binding. A service binding hands this Worker the URL its caller
 * wrote (`https://identity.internal/…`); only a request from the internet
 * carries a `workers.dev` name, and Cloudflare routes by that name, so a
 * stranger cannot dress one up as the other.
 *
 * The first line of defence is that the Worker has no public address at all
 * (`workers_dev: false`, asserted by tests/api-edge/src/fleet-exposure.test.ts).
 * This is the second: if that flag is ever flipped back, every route here
 * still answers a public request with 404. It needs no secret.
 */
export function arrivedOnPublicHostname(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "workers.dev" || host.endsWith(".workers.dev");
}

export function successResponse<T>(data: T, requestId: string, status = 200): Response {
  return Response.json(
    {
      data,
      meta: { requestId, cursor: null },
    },
    { status, headers: { "content-type": "application/json" } },
  );
}

export function errorResponse(
  code: ErrorCode | string,
  message: string,
  status: number,
  requestId: string,
  details?: Record<string, unknown>,
): Response {
  return Response.json(
    {
      error: { code, message, details: details ?? {}, requestId },
    },
    { status, headers: { "content-type": "application/json" } },
  );
}

export function notFound(requestId: string, path: string): Response {
  return errorResponse("not_found", `Route not found: ${path}`, 404, requestId);
}

export function methodNotAllowed(requestId: string): Response {
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

export function validationError(requestId: string, fields: Record<string, string[]>): Response {
  return errorResponse("validation_failed", "Validation failed", 422, requestId, { fields });
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}
