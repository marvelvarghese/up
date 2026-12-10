import type { ErrorCode } from "@saas/contracts/errors";
import { shouldEmitTimingLog, type Timings } from "@saas/contracts/timing";

/** Attach a `Server-Timing` header (when phases exist) and emit a structured
 *  timing log line. Returns the same response for chaining. */
export function withTimings(response: Response, requestId: string, route: string, timings: Timings): Response {
  const header = timings.header();
  if (header) response.headers.set("Server-Timing", header);
  // PERF14b: header always set; the log line is sampled to bound Workers Logs cost.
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
 * Every route here takes the actor from `x-actor-*` headers, which is sound
 * only while the caller is another Worker of the fleet over a service binding.
 * A service binding hands this Worker the URL its caller wrote
 * (`https://membership.internal/…`); only a request from the internet carries a
 * `workers.dev` name. The Worker has no public address (`workers_dev: false`,
 * asserted by tests/api-edge/src/fleet-exposure.test.ts); this is the second
 * line, for the day that flag is flipped by mistake. It needs no secret.
 */
export function arrivedOnPublicHostname(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "workers.dev" || host.endsWith(".workers.dev");
}

export function successResponse<T>(data: T, requestId: string, status = 200, cursor: string | null = null): Response {
  return Response.json(
    {
      data,
      meta: { requestId, cursor },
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
