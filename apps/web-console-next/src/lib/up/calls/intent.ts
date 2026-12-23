/**
 * What the person already said about a call before the page could act on it
 * (up-calls CL-4): they pressed Accept or Decline on the system's call
 * screen, or on a browser notification, while Up was closed or still
 * starting. The page learns of the call itself a moment later, when the
 * encrypted offer arrives; the answer is kept until then, for as long as a
 * call can still be ringing, and used once.
 */
import type { CallManager } from "./call-manager";

export type CallIntentAction = "accept" | "decline";

/** An answer given longer ago than this is for a call that has stopped ringing. */
export const CALL_INTENT_MS = 60_000;

export interface CallIntent {
  /** The person wants the ringing call (or the one about to ring) answered or declined. */
  want(action: CallIntentAction): void;
  /** Forget an answer not yet used. */
  clear(): void;
  stop(): void;
}

export function followCallIntent(calls: CallManager, now: () => number = Date.now): CallIntent {
  let wanted: { action: CallIntentAction; at: number } | null = null;
  const act = (): void => {
    if (!wanted) return;
    if (now() - wanted.at > CALL_INTENT_MS) {
      wanted = null;
      return;
    }
    const call = calls.current();
    if (!call || call.phase !== "incoming") return;
    const { action } = wanted;
    wanted = null;
    if (action === "accept") calls.accept(call.callId);
    else calls.decline(call.callId);
  };
  const off = calls.subscribe((event) => {
    if (event.type === "call" && event.call.phase === "incoming") act();
  });
  return {
    want(action) {
      wanted = { action, at: now() };
      act();
    },
    clear() {
      wanted = null;
    },
    stop() {
      wanted = null;
      off();
    },
  };
}

/**
 * The browser's half (the service worker's notification, public/sw.js):
 * "Accept" opens or focuses Up with `?call=accept`, or sends the open page a
 * message; "Decline" sends the open page a message. Returns how to stop.
 */
export function followWebCallActions(intent: CallIntent, scope: Window = window): () => void {
  try {
    const url = new URL(scope.location.href);
    const asked = url.searchParams.get("call");
    if (asked === "accept" || asked === "decline") {
      intent.want(asked);
      url.searchParams.delete("call");
      scope.history.replaceState(scope.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // No usable address: nothing was asked.
  }
  const worker = scope.navigator?.serviceWorker;
  if (!worker?.addEventListener) return () => undefined;
  const onMessage = (event: MessageEvent): void => {
    const data = event.data as { type?: unknown; action?: unknown } | null;
    if (data?.type === "up-call" && (data.action === "accept" || data.action === "decline")) intent.want(data.action);
  };
  worker.addEventListener("message", onMessage);
  return () => worker.removeEventListener("message", onMessage);
}

/** Take down the browser's "Incoming call" notification: the page is open now and shows the call itself. */
export function clearCallNotifications(scope: Window = window): void {
  const worker = scope.navigator?.serviceWorker;
  void worker
    ?.getRegistration?.()
    .then(async (registration) => {
      for (const notification of (await registration?.getNotifications({ tag: "up-call" })) ?? []) notification.close();
    })
    .catch(() => undefined);
}
