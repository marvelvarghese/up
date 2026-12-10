import type { AckEnvelopesResponse, SocketTicketResponse } from "@saas/contracts/messaging";
import {
  MAILBOX_SUBPROTOCOL,
  MAILBOX_TICKET_SUBPROTOCOL_PREFIX,
  MESSAGING_LIMITS,
} from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember, isActiveMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { ackEnvelopes, openMailboxSocket, storeSocketTicket } from "../mailbox-client.js";
import { readJsonBody, validateAcks } from "../validation.js";
import { bodyError, mailboxMissing, repositoryError, unavailable } from "./shared.js";

// The device's socket, the ticket that opens it, and acks over HTTP.
//
// WHY A TICKET. The session is a bearer token the console keeps in
// localStorage and sends as `Authorization` (apps/api-edge/src/resolve-actor.ts).
// A browser cannot set that header on a WebSocket, and there is no cookie the
// browser would send by itself. Putting the session token in the URL would
// write it into logs and history. So the owner of a device asks, over an
// ordinary authenticated request, for a ticket that is
//   - random (256 bits), and kept by the server only as its SHA-256;
//   - bound to the account, the workspace and the device (it is stored in
//     that device's Mailbox, next to the account and workspace it was minted
//     for);
//   - good for thirty seconds and for one connection: the Mailbox deletes it
//     in the statement that finds it;
//   - presented in `Sec-WebSocket-Protocol`, never in the URL.

const TICKET_RE = /^[A-Za-z0-9_-]{43}$/;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function noStore(response: Response): Response {
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * POST /v1/organizations/{org}/devices/{dev}/socket-tickets
 *
 * Only the member who owns the device gets one; anyone else's device id
 * answers 404, like one that does not exist.
 */
export async function handleCreateSocketTicket(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (mailboxMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  // One clock reading for the whole ticket: the Mailbox compares its expiry
  // against the same Date.now().
  const issuedAt = Date.now();
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    // Proves the device is active and the caller's, and records its use.
    const device = await createMessagingRepository(executor).touchDevice(
      orgId,
      actor.subjectId,
      deviceId,
      new Date(issuedAt),
    );
    if (!device.ok) return repositoryError(device.error, requestId);
  } finally {
    await executor.dispose();
  }

  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const ticket = base64Url(random);
  const expiresAt = issuedAt + MESSAGING_LIMITS.socketTicketTtlSeconds * 1000;

  const stored = await storeSocketTicket(env, orgId, deviceId, {
    hash: await sha256Hex(ticket),
    userId: actor.subjectId,
    orgId,
    expiresAt,
  });
  if (!stored) return unavailable(requestId);

  const body: SocketTicketResponse = { ticket, expiresAt: new Date(expiresAt).toISOString() };
  return noStore(successResponse(body, requestId, 201));
}

/** The ticket among the offered subprotocols, or null unless the offer is exactly right. */
function ticketFromProtocols(header: string | null): string | null {
  if (!header) return null;
  const offered = header.split(",").map((value) => value.trim());
  if (!offered.includes(MAILBOX_SUBPROTOCOL)) return null;
  const tickets = offered.filter((value) => value.startsWith(MAILBOX_TICKET_SUBPROTOCOL_PREFIX));
  if (tickets.length !== 1) return null;
  const ticket = tickets[0]!.slice(MAILBOX_TICKET_SUBPROTOCOL_PREFIX.length);
  return TICKET_RE.test(ticket) ? ticket : null;
}

/**
 * GET /v1/organizations/{org}/devices/{dev}/socket (WebSocket upgrade)
 *
 * There is no session on this request, by design: the ticket is the
 * credential. Every refusal is the same 401, so the route says nothing about
 * which device ids exist.
 *
 * The device is looked up again here, and its owner's membership asked again,
 * although both were checked when the ticket was minted at most thirty
 * seconds ago: a device revoked or a member removed in between must not get
 * a socket.
 */
export async function handleOpenSocket(
  request: Request,
  env: Env,
  requestId: string,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("bad_request", "This route is a WebSocket upgrade", 426, requestId);
  }
  const refuse = (): Response => errorResponse("unauthenticated", "Authentication required", 401, requestId);

  const ticket = ticketFromProtocols(request.headers.get("sec-websocket-protocol"));
  if (!ticket) return refuse();
  if (mailboxMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  let ownerId: string;
  try {
    const device = await createMessagingRepository(executor).findActiveDevice(orgId, deviceId);
    if (!device.ok) return device.error.kind === "not_found" ? refuse() : unavailable(requestId);
    ownerId = device.value.userId;
  } finally {
    await executor.dispose();
  }
  if (!(await isActiveMember(env, ownerId, orgId, requestId))) return refuse();

  // The Mailbox redeems the ticket (once) against the owner and workspace it
  // was minted for, and answers 101 with the socket.
  let response: Response;
  try {
    response = await openMailboxSocket(env, orgId, deviceId, ownerId, await sha256Hex(ticket));
  } catch {
    return unavailable(requestId);
  }
  if (response.status === 101) return response;
  return refuse();
}

/**
 * POST /v1/organizations/{org}/devices/{dev}/acks
 *
 * The device has the envelopes; delete them. The same thing as an `ack`
 * frame on the socket, for a client that would rather not depend on the
 * socket being up. Unknown ids are ignored, so an ack can be repeated.
 */
export async function handleAckEnvelopes(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateAcks(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);

  if (mailboxMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const device = await createMessagingRepository(executor).findActiveDevice(orgId, deviceId);
    if (!device.ok) return repositoryError(device.error, requestId);
    // Someone else's device is "not found", like one that does not exist.
    if (device.value.userId !== actor.subjectId) return errorResponse("not_found", "Not found", 404, requestId);
  } finally {
    await executor.dispose();
  }

  const acked = await ackEnvelopes(env, orgId, deviceId, valid.value.ids);
  if (acked === null) return unavailable(requestId);
  const body: AckEnvelopesResponse = { acked };
  return successResponse(body, requestId);
}
