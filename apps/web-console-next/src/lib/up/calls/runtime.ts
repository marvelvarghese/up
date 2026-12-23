/**
 * Calls for this device, put together (up-calls): the call manager over the
 * messenger, the relay route and a media layer, and the thread notices the
 * manager's log turns into.
 *
 * Where a page cannot make a call at all (no `RTCPeerConnection`, or no way
 * to ask for a microphone) no media layer is given, no manager is made, and
 * the device behaves as a client that does not know calls: a `call` payload
 * is acked and ignored, and the chat shows no call button.
 */
import type { CallRelayCredentialsResponse } from "@saas/contracts/messaging";
import type { Messenger } from "../messenger";
import { CallManager } from "./call-manager";
import type { CallHost } from "./host";
import type { CallMediaLayer } from "./media";
import { callCountsAsUnread, callNoticeMessage } from "./notice";
import { RelaySource } from "./relay";

export interface CallRuntimeOptions {
  messenger: Messenger;
  fetchRelay(): Promise<CallRelayCredentialsResponse>;
  /** Null: this page cannot make calls. */
  media: CallMediaLayer | null;
  /** The member's "always relay calls" choice, read when a call opens its media. */
  relayOnly?: () => boolean;
}

export interface CallRuntime {
  calls: CallManager;
  relay: RelaySource;
  stop(): void;
}

/** Every call this device hears the end of leaves one notice in its thread. */
export function keepCallNotices(calls: CallManager, host: CallHost): () => void {
  return calls.subscribe((event) => {
    if (event.type !== "log") return;
    const message = callNoticeMessage(event.entry, host.userId);
    void host.note(message, callCountsAsUnread(message.call!)).catch(() => undefined);
  });
}

/** Start calls on a messenger. Null when this page has no media layer. */
export function startCalls({ messenger, fetchRelay, media, relayOnly }: CallRuntimeOptions): CallRuntime | null {
  if (!media) return null;
  const host = messenger.calls;
  const relay = new RelaySource({ fetch: fetchRelay, now: () => host.now() });
  const calls = new CallManager({ host, media, relay, ...(relayOnly ? { relayOnly } : {}) });
  keepCallNotices(calls, host);
  return { calls, relay, stop: () => calls.stop() };
}
