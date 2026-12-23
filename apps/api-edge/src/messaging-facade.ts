import type { Env } from "./env.js";
import { isAllowedOrigin } from "./cors.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import {
  enforceAccountRateLimit,
  enforceRateLimit,
  hasAccountRateLimit,
  mergeRateLimitHeaders,
  type RouteFamily,
} from "./rate-limit.js";
import { ATTACHMENT_ERROR_CODES, ATTACHMENT_LIMITS } from "@saas/contracts/messaging";
import { createTimings } from "@saas/contracts/timing";
import {
  IDEMPOTENCY_KEY_HEADER,
  describeIdempotencyKeyParseError,
  parseIdempotencyKey,
} from "@saas/contracts/idempotency";

// Up messenger (up-messenger UP2 and UP3), served by `apps/messaging-worker`:
// devices, prekeys and prekey bundles; conversations; sending; the device
// socket and acks. The edge authenticates the session and forwards the actor;
// the worker checks workspace membership, conversation membership and device
// ownership.
//
// The bodies that pass through here carry PUBLIC keys and CIPHERTEXT. The edge
// neither reads nor logs them: a body is handed on as the stream it arrived as.

const ORG = "\\/v1\\/organizations\\/[^/]+";
const DEVICES_RE = new RegExp(`^${ORG}\\/devices$`);
const DEVICE_LINKS_RE = new RegExp(`^${ORG}\\/devices\\/links$`);
const DEVICE_LINK_RE = new RegExp(`^${ORG}\\/devices\\/links\\/[^/]+$`);
const DEVICE_LINK_APPROVE_RE = new RegExp(`^${ORG}\\/devices\\/links\\/[^/]+\\/approve$`);
const DEVICE_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+$`);
const DEVICE_PREKEYS_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/prekeys$`);
const DEVICE_PREKEY_COUNT_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/prekeys\\/count$`);
const DEVICE_SOCKET_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/socket$`);
const DEVICE_SOCKET_TICKETS_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/socket-tickets$`);
const DEVICE_ACKS_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/acks$`);
const DEVICE_PUSH_SUBSCRIPTION_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/push-subscription$`);
const PUSH_CONFIG_RE = new RegExp(`^${ORG}\\/push\\/config$`);
// up-mesh MS-4: a device's mesh credential, and the workspace's offline pack.
const DEVICE_MESH_CREDENTIAL_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/mesh-credential$`);
const MESH_OFFLINE_PACK_RE = new RegExp(`^${ORG}\\/mesh\\/offline-pack$`);
// up-mesh MS-10: a phone with signal hands over envelopes the offline mesh carried.
const MESH_BRIDGE_RE = new RegExp(`^${ORG}\\/mesh\\/bridge$`);
// up-mesh MS-12: the native app's push token.
const DEVICE_NATIVE_PUSH_RE = new RegExp(`^${ORG}\\/devices\\/[^/]+\\/native-push$`);
const MEMBER_PREKEY_BUNDLES_RE = new RegExp(`^${ORG}\\/members\\/[^/]+\\/prekey-bundles$`);
const CONVERSATIONS_RE = new RegExp(`^${ORG}\\/conversations$`);
const CONVERSATION_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+$`);
const CONVERSATION_MEMBERS_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/members$`);
const CONVERSATION_MESSAGES_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/messages$`);
// up-flow FL-2: a member's own muted conversations.
const CONVERSATION_MUTE_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/mute$`);
const CONVERSATION_MUTES_RE = new RegExp(`^${ORG}\\/conversation-mutes$`);
// up-safety SF-1: a member's own block list.
const BLOCK_RE = new RegExp(`^${ORG}\\/blocks\\/[^/]+$`);
const BLOCKS_RE = new RegExp(`^${ORG}\\/blocks$`);
// up-safety SF-2: reports to a workspace's owners, and the owners' review.
const REPORTS_RE = new RegExp(`^${ORG}\\/reports$`);
const REPORT_RE = new RegExp(`^${ORG}\\/reports\\/[^/]+$`);
// up-groups GR-1: who a group's admins are.
const CONVERSATION_ROLES_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/roles$`);
// up-calls CL-1: short-lived credentials for the calls' media relay.
const CALL_RELAY_CREDENTIALS_RE = new RegExp(`^${ORG}\\/calls\\/relay-credentials$`);
// up-groups GR-3: a group's invite link, and joining with it.
const CONVERSATION_INVITE_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/invite$`);
const CONVERSATION_JOIN_RE = new RegExp(`^${ORG}\\/conversations\\/[^/]+\\/join$`);
// Status (UP7): end-to-end encrypted updates that expire after 24 hours.
const STATUS_RE = new RegExp(`^${ORG}\\/status$`);
const STATUS_ITEM_RE = new RegExp(`^${ORG}\\/status\\/[^/]+$`);
// Up messenger UP5: encrypted attachments.
const ATTACHMENTS_RE = new RegExp(`^${ORG}\\/attachments$`);
const ATTACHMENT_RE = new RegExp(`^${ORG}\\/attachments\\/[^/]+$`);
// Backup transfer (up-backup BK-4): ciphertext between one person's devices.
const TRANSFERS_RE = new RegExp(`^${ORG}\\/backup-transfers$`);
const TRANSFER_RE = new RegExp(`^${ORG}\\/backup-transfers\\/[^/]+$`);

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key"];

/** The methods each route accepts, or null when the path is not a messaging route. */
function allowedMethods(pathname: string): readonly string[] | null {
  if (DEVICES_RE.test(pathname)) return ["GET", "POST"];
  if (DEVICE_LINKS_RE.test(pathname)) return ["POST"];
  if (DEVICE_LINK_APPROVE_RE.test(pathname)) return ["POST"];
  if (DEVICE_LINK_RE.test(pathname)) return ["GET", "DELETE"];
  if (DEVICE_PREKEY_COUNT_RE.test(pathname)) return ["GET"];
  if (DEVICE_PREKEYS_RE.test(pathname)) return ["PUT"];
  if (DEVICE_SOCKET_RE.test(pathname)) return ["GET"];
  if (DEVICE_SOCKET_TICKETS_RE.test(pathname)) return ["POST"];
  if (DEVICE_ACKS_RE.test(pathname)) return ["POST"];
  if (DEVICE_PUSH_SUBSCRIPTION_RE.test(pathname)) return ["PUT", "DELETE"];
  if (PUSH_CONFIG_RE.test(pathname)) return ["GET"];
  if (DEVICE_MESH_CREDENTIAL_RE.test(pathname)) return ["POST"];
  if (MESH_OFFLINE_PACK_RE.test(pathname)) return ["GET"];
  if (MESH_BRIDGE_RE.test(pathname)) return ["POST"];
  if (DEVICE_NATIVE_PUSH_RE.test(pathname)) return ["PUT", "DELETE"];
  if (DEVICE_RE.test(pathname)) return ["DELETE"];
  if (MEMBER_PREKEY_BUNDLES_RE.test(pathname)) return ["GET"];
  if (CONVERSATIONS_RE.test(pathname)) return ["GET", "POST"];
  if (CONVERSATION_MEMBERS_RE.test(pathname)) return ["PUT"];
  if (CONVERSATION_MESSAGES_RE.test(pathname)) return ["POST"];
  if (CONVERSATION_MUTE_RE.test(pathname)) return ["PUT"];
  if (CONVERSATION_MUTES_RE.test(pathname)) return ["GET"];
  if (BLOCK_RE.test(pathname)) return ["PUT", "DELETE"];
  if (BLOCKS_RE.test(pathname)) return ["GET"];
  if (REPORTS_RE.test(pathname)) return ["GET", "POST"];
  if (REPORT_RE.test(pathname)) return ["PATCH"];
  if (CONVERSATION_ROLES_RE.test(pathname)) return ["PUT"];
  if (CALL_RELAY_CREDENTIALS_RE.test(pathname)) return ["POST"];
  if (CONVERSATION_INVITE_RE.test(pathname)) return ["GET", "PUT", "DELETE"];
  if (CONVERSATION_JOIN_RE.test(pathname)) return ["POST"];
  if (CONVERSATION_RE.test(pathname)) return ["GET"];
  if (STATUS_RE.test(pathname)) return ["GET", "POST"];
  if (STATUS_ITEM_RE.test(pathname)) return ["GET", "DELETE"];
  if (ATTACHMENTS_RE.test(pathname)) return ["POST"];
  if (ATTACHMENT_RE.test(pathname)) return ["GET", "DELETE"];
  if (TRANSFERS_RE.test(pathname)) return ["POST"];
  if (TRANSFER_RE.test(pathname)) return ["GET", "PUT", "DELETE"];
  return null;
}

export function isMessagingRoute(pathname: string): boolean {
  return allowedMethods(pathname) !== null;
}

/**
 * A bundle fetch spends one-time prekeys, so it is the one read that could be
 * used to drain another member's keys: it gets its own, durable family (see
 * `prekey_bundles` in ./rate-limit.ts), and a per-account cap on top. Sends
 * and the socket upgrade have their own budgets; everything else shares
 * `messaging`.
 */
export function messagingRouteFamily(pathname: string): RouteFamily {
  if (MEMBER_PREKEY_BUNDLES_RE.test(pathname)) return "prekey_bundles";
  if (CONVERSATION_MESSAGES_RE.test(pathname)) return "messaging_send";
  if (DEVICE_SOCKET_RE.test(pathname)) return "messaging_socket";
  if (STATUS_RE.test(pathname) || STATUS_ITEM_RE.test(pathname)) return "status";
  if (ATTACHMENTS_RE.test(pathname) || ATTACHMENT_RE.test(pathname)) return "attachments";
  if (TRANSFERS_RE.test(pathname) || TRANSFER_RE.test(pathname)) return "attachments";
  return "messaging";
}

export async function handleMessagingRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const methods = allowedMethods(pathname);
  if (!methods || !methods.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (DEVICE_SOCKET_RE.test(pathname)) return handleSocketUpgrade(request, env, requestId, pathname);

  const family = messagingRouteFamily(pathname);
  const forward = (): Promise<Response> => forwardAuthenticated(request, env, requestId, pathname, family);

  // A socket ticket is a credential, short-lived and single-use. It is never
  // written to the idempotency store, whatever header the request carries:
  // replaying one would hand back a ticket that is already spent.
  if (DEVICE_SOCKET_TICKETS_RE.test(pathname)) {
    const gate = await enforceRateLimit(request, requestId, env, family);
    if (gate.kind === "denied") return gate.response;
    return mergeRateLimitHeaders(await forward(), gate.headers);
  }

  // An attachment is up to 25 MB of ciphertext: it never goes through the
  // idempotency store (which would buffer and keep the body), and an
  // oversized one is refused here from its Content-Length, before the body
  // is read. A repeated upload stores a second copy under a new id; the
  // client sends the id it got, so nothing refers to the extra one.
  if (ATTACHMENTS_RE.test(pathname) || ATTACHMENT_RE.test(pathname)) {
    if (request.method === "POST") {
      const declared = request.headers.get("content-length");
      if (declared === null || !/^\d{1,12}$/.test(declared)) {
        return errorResponse(
          ATTACHMENT_ERROR_CODES.ATTACHMENT_LENGTH_REQUIRED,
          "An attachment upload must state its Content-Length.",
          411,
          requestId,
        );
      }
      if (Number(declared) > ATTACHMENT_LIMITS.maxCiphertextBytes) {
        return errorResponse(
          ATTACHMENT_ERROR_CODES.ATTACHMENT_TOO_LARGE,
          `An attachment can be at most ${ATTACHMENT_LIMITS.maxPlaintextBytes / (1024 * 1024)} MB.`,
          413,
          requestId,
          { limit: ATTACHMENT_LIMITS.maxPlaintextBytes },
        );
      }
    }
    const gate = await enforceRateLimit(request, requestId, env, family);
    if (gate.kind === "denied") return gate.response;
    return mergeRateLimitHeaders(await forward(), gate.headers);
  }

  // up-safety SF-2: a report, and the owners' answers about one, carry text a
  // member chose to disclose to the owners. They never go through the
  // idempotency store, which would keep a copy of the answer. A repeated POST
  // makes a second report (the owners see both); a repeated PATCH finds the
  // report no longer open and is answered 404.
  if (REPORTS_RE.test(pathname) || REPORT_RE.test(pathname)) {
    const gate = await enforceRateLimit(request, requestId, env, family);
    if (gate.kind === "denied") return gate.response;
    return mergeRateLimitHeaders(await forward(), gate.headers);
  }

  // A send is made repeat-safe by the recipients' Mailboxes, not here: each
  // Mailbox remembers the request's Idempotency-Key with the copy it stored
  // and answers a repeat without storing it again (up-messenger UP-11). The
  // KV lookup and write this route used to pass through cost ~0.8 s a send.
  // The key is still checked, so a malformed one is refused the same way.
  if (CONVERSATION_MESSAGES_RE.test(pathname)) {
    const parsed = parseIdempotencyKey(request.headers.get(IDEMPOTENCY_KEY_HEADER));
    if (!parsed.ok) {
      return errorResponse("validation_failed", describeIdempotencyKeyParseError(parsed.reason), 400, requestId, {
        header: IDEMPOTENCY_KEY_HEADER,
        reason: parsed.reason,
      });
    }
    const gate = await enforceRateLimit(request, requestId, env, family);
    if (gate.kind === "denied") return gate.response;
    return mergeRateLimitHeaders(await forward(), gate.headers);
  }

  return replayOrExecute(request, requestId, env, family, forward);
}

async function forwardAuthenticated(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
  family: RouteFamily,
): Promise<Response> {
  if (!env.IDENTITY_WORKER) {
    return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
  }
  if (!env.MESSAGING_WORKER) {
    return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
  }

  const timings = createTimings();
  const endTotal = timings.start("edge_total");
  const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
  if ("error" in sessionResult) {
    return sessionResult.error;
  }

  // Now that the account is known: the caps that follow the person rather
  // than the session token (see ACCOUNT_LIMITS in ./rate-limit.ts).
  if (hasAccountRateLimit(family)) {
    const denied = await timings.measure("edge_account_ratelimit", () =>
      enforceAccountRateLimit(env, requestId, family, sessionResult.subjectId),
    );
    if (denied) return denied;
  }

  // The actor headers are set here and nowhere else: whatever the browser
  // sent under these names is dropped, never forwarded.
  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("x-actor-subject-id", sessionResult.subjectId);
  headers.set("x-actor-subject-type", sessionResult.subjectType);
  headers.set("x-actor-email", sessionResult.email);
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const url = new URL(request.url);
  const target = new URL(pathname + url.search, "https://messaging.internal");

  const init: RequestInit = { method: request.method, headers };
  if (request.method === "POST" || request.method === "PUT") {
    // An attachment is streamed at the length it declared (at most 25 MB,
    // checked above), so the messaging worker receives its Content-Length and
    // a body longer or shorter than that fails the stream. Every other body is
    // handed on as the stream it arrived as. Neither is read here.
    const declared = Number(request.headers.get("content-length"));
    if (
      family === "attachments" &&
      request.body &&
      Number.isSafeInteger(declared) &&
      declared > 0 &&
      typeof FixedLengthStream !== "undefined"
    ) {
      const sized = new FixedLengthStream(declared);
      void request.body.pipeTo(sized.writable).catch(() => undefined);
      init.body = sized.readable;
    } else {
      init.body = request.body;
    }
  }

  try {
    const downstream = await timings.measure("edge_downstream", () =>
      env.MESSAGING_WORKER!.fetch(target.toString(), init),
    );
    const response = new Response(downstream.body, {
      status: downstream.status,
      headers: downstream.headers,
    });
    endTotal();
    return withEdgeTimings(response, requestId, "edge.messaging", timings);
  } catch {
    return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
  }
}

/**
 * GET /v1/organizations/{org}/devices/{dev}/socket: the WebSocket upgrade.
 *
 * NO SESSION IS RESOLVED HERE. The console keeps its session as a bearer
 * token and sends it in `Authorization`; a browser cannot set that header on
 * a WebSocket. The credential is a single-use ticket the device's owner got
 * from `POST …/socket-tickets` (an authenticated request) no more than thirty
 * seconds ago, carried in `Sec-WebSocket-Protocol`. The edge forwards that
 * header untouched and reads nothing from the query string: the ticket is
 * redeemed by the device's Mailbox, behind messaging-worker.
 *
 * A browser also says where the page came from. An `Origin` that is not one
 * of the console's is refused before anything else happens; a client that
 * sends none (not a browser) still needs a ticket.
 *
 * The 101 answer carries the socket and must be returned exactly as it came:
 * rebuilding the Response would drop it.
 */
async function handleSocketUpgrade(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("bad_request", "This route is a WebSocket upgrade", 426, requestId);
  }
  const origin = request.headers.get("origin");
  if (origin && !isAllowedOrigin(origin, env)) {
    return errorResponse("forbidden", "Origin not allowed", 403, requestId);
  }

  const gate = await enforceRateLimit(request, requestId, env, "messaging_socket");
  if (gate.kind === "denied") return gate.response;

  if (!env.MESSAGING_WORKER) {
    return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
  }

  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("upgrade", "websocket");
  const protocols = request.headers.get("sec-websocket-protocol");
  if (protocols) headers.set("sec-websocket-protocol", protocols);

  try {
    // The path only: nothing in the query string reaches the worker.
    return await env.MESSAGING_WORKER.fetch(new URL(pathname, "https://messaging.internal").toString(), {
      method: "GET",
      headers,
    });
  } catch {
    return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
  }
}
