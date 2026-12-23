import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { resolveActor } from "./resolve-actor.js";
import { accountRateLimitVerdict, enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";
import { WORKERS_DEV_SUBDOMAIN } from "./app-config.js";
import { LinkNotAllowed, dohResolver, fetchLinkImage, fetchLinkPreview, type LinkPreviewDeps } from "./link-preview.js";
import { LINK_PREVIEW_ERROR_CODES, LINK_PREVIEW_LIMITS, type LinkPreviewResponse } from "@saas/contracts/link-preview";
import { createTimings } from "@saas/contracts/timing";

// Link previews (up-media MD-5), answered by the edge itself: no worker
// behind it, no table, no object. A signed-in person's device asks what a
// page calls itself, so that the BROWSER never contacts the linked site.
//
//   POST /v1/link-preview         { url }  ->  { preview | null }
//   POST /v1/link-preview/image   { url }  ->  the picture's bytes
//
// The address is in the body: it is never in a path, a query, a header or a
// log line, and no error repeats it. Nothing is stored (so the idempotency
// store is not used: it would keep the answer) and nothing is cached.

const PAGE = "/v1/link-preview";
const IMAGE = "/v1/link-preview/image";
/** A request body: `{ "url": "…" }` and nothing much else. */
const MAX_BODY_BYTES = LINK_PREVIEW_LIMITS.maxUrlLength + 256;

export function isLinkPreviewRoute(pathname: string): boolean {
  return pathname === PAGE || pathname === IMAGE;
}

/** The outbound side, replaceable in tests. */
export interface LinkPreviewOverrides {
  deps?: Partial<LinkPreviewDeps>;
}

async function readUrl(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return undefined;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return undefined;
  try {
    const body = JSON.parse(text) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).url : undefined;
  } catch {
    return undefined;
  }
}

export async function handleLinkPreviewRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
  overrides: LinkPreviewOverrides = {},
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);

  const gate = await enforceRateLimit(request, requestId, env, "link_preview");
  if (gate.kind === "denied") return gate.response;

  const timings = createTimings();
  const endTotal = timings.start("edge_total");
  const actor = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
  if ("error" in actor) return actor.error;
  // The cap that follows the person, whatever number of sessions they hold.
  const verdict = await accountRateLimitVerdict(env, requestId, "link_preview", actor.subjectId);
  if (verdict instanceof Response) return verdict;
  // This route makes the edge fetch somewhere else, so it does not run uncounted: with the limiter's backend
  // missing or failing (where every other route fails open) it fetches nothing and has nothing to show.
  const uncounted = verdict === "unlimited" || gate.unlimited === true;

  const outbound = (url: string, init: RequestInit) => fetch(url, init);
  const deps: LinkPreviewDeps = {
    fetch: outbound,
    resolve: dohResolver(outbound),
    selfHost: new URL(request.url).hostname,
    // The deployment's hosts by configuration, so the rule holds whatever name the edge was reached on.
    ownHosts: [`${WORKERS_DEV_SUBDOMAIN}.workers.dev`, ...(env.CONSOLE_CUSTOM_DOMAIN ? [env.CONSOLE_CUSTOM_DOMAIN] : [])],
    ...overrides.deps,
  };
  const notAllowed = () =>
    errorResponse(LINK_PREVIEW_ERROR_CODES.LINK_NOT_ALLOWED, "That address cannot be previewed.", 400, requestId);

  const target = await readUrl(request);
  let response: Response;
  try {
    if (pathname === IMAGE) {
      const image = uncounted ? null : await timings.measure("edge_downstream", () => fetchLinkImage(target, deps));
      response = image
        ? new Response(new Uint8Array(image.bytes).buffer as ArrayBuffer, {
            status: 200,
            headers: {
              "content-type": image.type,
              "content-length": String(image.bytes.byteLength),
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              // Bytes from somewhere else: never a document, never script.
              "content-security-policy": "default-src 'none'; sandbox",
              "content-disposition": "attachment",
            },
          })
        : errorResponse(LINK_PREVIEW_ERROR_CODES.LINK_IMAGE_UNAVAILABLE, "There is no picture to show.", 404, requestId);
    } else {
      const preview = uncounted ? null : await timings.measure("edge_downstream", () => fetchLinkPreview(target, deps));
      const data: LinkPreviewResponse = { preview };
      response = Response.json({ data, meta: { requestId } }, { status: 200, headers: { "cache-control": "no-store" } });
    }
  } catch (error) {
    // Whatever went wrong, the answer says nothing about the address, and nothing is logged.
    response = error instanceof LinkNotAllowed ? notAllowed() : errorResponse("internal_error", "The preview could not be made.", 502, requestId);
  }
  endTotal();
  return mergeRateLimitHeaders(withEdgeTimings(response, requestId, "edge.link_preview", timings), gate.headers);
}
