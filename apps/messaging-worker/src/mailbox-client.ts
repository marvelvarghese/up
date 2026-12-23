import type { Env } from "./env.js";
import { devicePublicId } from "./ids.js";
import {
  MAILBOX_HEADERS,
  MAILBOX_ORIGIN,
  type AckRequest,
  type AckResponse,
  type DeliverRequest,
  type DeliverResponse,
  type RevokeResponse,
  type SpendRequest,
  type SpendResponse,
  type StoreTicketRequest,
} from "./mailbox.js";

// How the Worker reaches a device's Mailbox Durable Object (./mailbox.ts).
//
// The object's name is the workspace and the device together, so a device id
// presented under the wrong workspace addresses a different, empty object
// rather than someone's mailbox. Every caller has already checked in D1 that
// the device exists in that workspace; this is the second lock, not the first.

function stub(env: Env, orgId: string, deviceId: string): DurableObjectStub {
  const namespace = env.MAILBOX!;
  return namespace.get(namespace.idFromName(`${orgId}/${deviceId}`));
}

async function post(env: Env, orgId: string, deviceId: string, path: string, body?: unknown): Promise<Response> {
  return stub(env, orgId, deviceId).fetch(`${MAILBOX_ORIGIN}${path}`, {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

export type Delivery =
  | { outcome: "stored"; id: string; deliveredLive: boolean; callPush?: boolean }
  /** An ephemeral envelope: offered to an open socket, never stored. */
  | { outcome: "offered" }
  /** The device was revoked after the device list was checked: its copy is dropped. */
  | { outcome: "revoked" }
  | { outcome: "failed" };

/**
 * Hand one envelope to one device's mailbox. Tried twice: the first failure
 * of a Durable Object call is often the object being moved or restarted.
 * A second attempt can only duplicate an envelope if the first one stored it
 * and then lost its answer; a duplicate is a ciphertext the recipient's
 * ratchet refuses, a missing envelope is a lost message.
 */
export async function deliverEnvelope(
  env: Env,
  orgId: string,
  deviceId: string,
  request: DeliverRequest,
): Promise<Delivery> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await post(env, orgId, deviceId, "/deliver", request);
      if (response.status === 410) return { outcome: "revoked" };
      if (!response.ok) continue;
      const body = (await response.json()) as DeliverResponse;
      return body.id === null
        ? { outcome: "offered" }
        : { outcome: "stored", id: body.id, deliveredLive: Boolean(body.deliveredLive), ...(body.callPush === undefined ? {} : { callPush: body.callPush }) };
    } catch {
      // try once more
    }
  }
  return { outcome: "failed" };
}

/**
 * Take `count` from a sending device's bridge budget (HD-9), kept by that
 * device's own Mailbox. `false` when it has none left; `null` when the
 * Mailbox could not be asked (the caller answers "retry" either way).
 */
export async function spendBridgeBudget(
  env: Env,
  orgId: string,
  senderDeviceId: string,
  count: number,
  limit: number,
  windowSec: number,
): Promise<boolean | null> {
  try {
    const response = await post(env, orgId, senderDeviceId, "/spend", { count, limit, windowSec } satisfies SpendRequest);
    if (!response.ok) return response.status === 410 ? false : null;
    return Boolean(((await response.json()) as SpendResponse).allowed);
  } catch {
    return null;
  }
}

/** Delete acknowledged envelopes. Null when the mailbox could not be reached. */
export async function ackEnvelopes(env: Env, orgId: string, deviceId: string, ids: string[]): Promise<number | null> {
  try {
    const response = await post(env, orgId, deviceId, "/acks", { ids } satisfies AckRequest);
    if (!response.ok) return null;
    return ((await response.json()) as AckResponse).acked;
  } catch {
    return null;
  }
}

/** Register a socket ticket's hash with the mailbox. False when it was refused or unreachable. */
export async function storeSocketTicket(
  env: Env,
  orgId: string,
  deviceId: string,
  ticket: StoreTicketRequest,
): Promise<boolean> {
  try {
    return (await post(env, orgId, deviceId, "/tickets", ticket)).ok;
  } catch {
    return false;
  }
}

/**
 * Close a revoked device's socket and empty its mailbox for good. Tried
 * twice; null when the mailbox could not be reached either time.
 */
export async function revokeMailbox(env: Env, orgId: string, deviceId: string): Promise<RevokeResponse | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await post(env, orgId, deviceId, "/revoke");
      if (response.ok) return (await response.json()) as RevokeResponse;
    } catch {
      // try once more
    }
  }
  return null;
}

/**
 * Forward a WebSocket upgrade to the device's mailbox. The answer is the
 * mailbox's own: a 101 carrying the socket, or a refusal.
 */
export function openMailboxSocket(
  env: Env,
  orgId: string,
  deviceId: string,
  userId: string,
  ticketHash: string,
): Promise<Response> {
  return stub(env, orgId, deviceId).fetch(`${MAILBOX_ORIGIN}/socket`, {
    method: "GET",
    headers: {
      upgrade: "websocket",
      [MAILBOX_HEADERS.ticketHash]: ticketHash,
      [MAILBOX_HEADERS.userId]: userId,
      [MAILBOX_HEADERS.orgId]: orgId,
      [MAILBOX_HEADERS.deviceId]: devicePublicId(deviceId),
    },
  });
}
