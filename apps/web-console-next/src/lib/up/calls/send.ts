/**
 * Sending a call signal (up-calls design §2.3). A signal does not go through
 * the outbox: a call that waits behind a photo upload, or that is retried a
 * minute later, is worse than one that fails at once. It is encrypted for
 * every other device in the conversation and posted now; a stale device list
 * (409) is taken and the signal encrypted again, twice at most.
 *
 * Stored or ephemeral is decided by the signal's type (./wire.ts), never by
 * the caller.
 */
import type { DeviceListMismatchDetails } from "@saas/contracts/messaging";
import type { CallHost } from "./host";
import { isStoredSignal, type CallPayload, type CallSignal } from "./wire";

export class CallSendError extends Error {
  constructor(readonly code: "no_conversation" | "blocked" | "refused" | "unreachable") {
    super(code);
    this.name = "CallSendError";
  }
}

const MAX_TRIES = 3;

function mismatch(error: unknown): DeviceListMismatchDetails | null {
  if (!error || typeof error !== "object") return null;
  const e = error as { status?: unknown; code?: unknown; details?: unknown };
  if (e.status !== 409 || e.code !== "device_list_mismatch") return null;
  const details = e.details as DeviceListMismatchDetails | undefined;
  return details && Array.isArray(details.devices) ? details : null;
}

function statusOf(error: unknown): number | null {
  const status = error && typeof error === "object" ? (error as { status?: unknown }).status : null;
  return typeof status === "number" ? status : null;
}

/** Send one signal of a call to every other device in its conversation. Resolves to the server's time for a stored signal. */
export async function sendCallSignal(host: CallHost, conversationId: string, callId: string, signal: CallSignal): Promise<{ sentAt: string | null }> {
  const stored = isStoredSignal(signal);
  const payload: CallPayload = {
    v: 1,
    kind: "call",
    id: host.newId(),
    conversationId,
    sentAt: new Date(host.now()).toISOString(),
    callId,
    signal,
  };
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    let conversation = host.conversation(conversationId);
    if (!conversation || conversation.kind !== "direct" || conversation.left) throw new CallSendError("no_conversation");
    if (host.blocked(conversation)) throw new CallSendError("blocked");
    if (conversation.devices === null) {
      await host.primeDevices(conversationId).catch(() => undefined);
      conversation = host.conversation(conversationId);
      if (!conversation) throw new CallSendError("no_conversation");
    }
    const body = await host.encrypt(conversation, payload);
    // CL-4: the offer is what rings a phone whose app is closed; the server is told only that it starts a call.
    if (signal.type === "offer") body.call = true;
    if (!stored) {
      body.ephemeral = true;
      // Nobody to offer it to: an ephemeral signal is simply dropped.
      if (body.envelopes.length === 0) return { sentAt: null };
    }
    try {
      const answer = await host.post(conversationId, body);
      return { sentAt: stored ? answer.sentAt : null };
    } catch (error) {
      const details = mismatch(error);
      if (details) {
        await host.setDevices(conversationId, details.devices);
        continue;
      }
      const status = statusOf(error);
      throw new CallSendError(status !== null && status >= 400 && status < 500 ? "refused" : "unreachable");
    }
  }
  throw new CallSendError("refused");
}
