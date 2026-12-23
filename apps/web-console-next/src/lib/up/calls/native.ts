/**
 * The native apps' call integration, as the page sees it (up-calls CL-4):
 * the `UpCalls` plugin in apps/mobile. On iOS it is CallKit and PushKit, on
 * Android the telecom framework and a call notification. The plugin owns the
 * system's call screen and the sound's route; every rule of a call stays in
 * the page (./call-manager.ts). The page tells the plugin what a call is
 * doing; the plugin tells the page what the person pressed.
 *
 * A CALL PUSH WAKES THE APP BEFORE THE PAGE KNOWS ANYTHING. The push says only
 * that a call is ringing (it names nobody), so the system's call screen first
 * shows "Up". When the page has connected and decrypted the offer it reports
 * the call, and the plugin fills in who is calling. If the person answered
 * before that, `pending()` says so and the call is accepted as soon as it is
 * known. If no ringing call turns up (it was cancelled, or the push was
 * late), `clearPending()` takes the system's call screen down.
 *
 * On the web there is no plugin and none of this runs.
 */
import type { CallEnd, CallManager, CallView } from "./call-manager";
import { followCallIntent, type CallIntent } from "./intent";

export type NativeCallEnd = "ended" | "missed" | "declined" | "failed" | "elsewhere";

export interface NativeCallsPlugin {
  /** iOS: the PushKit token Apple delivers call pushes to; null until there is one, and always on Android. */
  voipToken(): Promise<{ token: string | null }>;
  reportIncoming(options: { callId: string; name: string; video: boolean }): Promise<void>;
  reportOutgoing(options: { callId: string; name: string; video: boolean }): Promise<void>;
  reportConnected(options: { callId: string }): Promise<void>;
  reportEnded(options: { callId: string; reason: NativeCallEnd }): Promise<void>;
  /** What the person pressed on the system's call screen before the page was listening. */
  pending(): Promise<{ action: "answer" | "decline" | null }>;
  /** The push that woke the app led to no ringing call: take the system's call screen down. */
  clearPending(): Promise<void>;
  /** The loudspeaker, or the earpiece. */
  setSpeaker(options: { on: boolean }): Promise<void>;
  addListener(event: "answer" | "end", listener: () => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "mute", listener: (state: { muted: boolean }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "voipToken", listener: (state: { token: string }) => void): Promise<{ remove(): Promise<void> }>;
}

/** How the system's call screen should say a call ended. */
export function nativeEndOf(end: CallEnd | null): NativeCallEnd {
  switch (end) {
    case "missed":
    case "no-answer":
    case "cancelled":
      return "missed";
    case "declined":
    case "busy":
      return "declined";
    case "answered-elsewhere":
    case "declined-elsewhere":
      return "elsewhere";
    case "failed":
    case "unverified":
    case "no-media":
    case "unreachable":
    case "blocked":
      return "failed";
    default:
      return "ended";
  }
}

export interface NativeCallBinding {
  intent: CallIntent;
  /**
   * The page is connected and has taken what was waiting for it. If the app
   * was woken for a call and none is ringing, the system's call screen goes.
   */
  settled(): void;
  stop(): void;
}

/** Keep the system's call screen and the call manager in step. */
export function bindNativeCalls(options: { calls: CallManager; plugin: NativeCallsPlugin; nameOf(userId: string): string; now?: () => number }): NativeCallBinding {
  const { calls, plugin, nameOf } = options;
  const intent = followCallIntent(calls, options.now);
  const quiet = (work: Promise<unknown>): void => void work.catch(() => undefined);
  /** The call the plugin has been told about, and how far. */
  let told: { callId: string; connected: boolean } | null = null;
  let stopped = false;

  const onCall = (call: CallView): void => {
    const about = { callId: call.callId, name: nameOf(call.peerUserId), video: call.media === "video" };
    if (call.phase === "ended") {
      // A call that gave way to the other side's call (glare) was never shown by the system.
      if (told?.callId === call.callId) {
        told = null;
        quiet(plugin.reportEnded({ callId: call.callId, reason: nativeEndOf(call.end) }));
      }
      return;
    }
    if (told?.callId !== call.callId) {
      told = { callId: call.callId, connected: false };
      quiet(call.direction === "incoming" ? plugin.reportIncoming(about) : plugin.reportOutgoing(about));
    }
    if (call.phase === "connected" && !told.connected) {
      told.connected = true;
      quiet(plugin.reportConnected({ callId: call.callId }));
    }
  };

  const offCalls = calls.subscribe((event) => {
    if (event.type === "call") onCall(event.call);
  });
  const handles: { remove(): Promise<void> }[] = [];
  const listen = (adding: Promise<{ remove(): Promise<void> }>): void => {
    void adding.then((handle) => (stopped ? void handle.remove().catch(() => undefined) : handles.push(handle))).catch(() => undefined);
  };
  listen(plugin.addListener("answer", () => intent.want("accept")));
  listen(
    plugin.addListener("end", () => {
      const call = calls.current();
      // Ringing: a decline. In a call: a hang-up. Not known yet: a decline for the call about to arrive.
      if (call) calls.hangup(call.callId);
      else intent.want("decline");
    }),
  );
  listen(
    plugin.addListener("mute", ({ muted }) => {
      const call = calls.current();
      if (call) calls.setMuted(call.callId, muted);
    }),
  );
  quiet(
    plugin.pending().then(({ action }) => {
      if (stopped) return;
      if (action === "answer") intent.want("accept");
      else if (action === "decline") intent.want("decline");
    }),
  );
  const current = calls.current();
  if (current) onCall(current);

  return {
    intent,
    settled() {
      if (stopped || calls.current()) return;
      intent.clear();
      quiet(plugin.clearPending());
    },
    stop() {
      stopped = true;
      offCalls();
      intent.stop();
      for (const handle of handles.splice(0)) quiet(handle.remove());
    },
  };
}

/** The plugin, in the native app only; null on the web and in an app built before CL-4. */
export async function nativeCallsPlugin(): Promise<NativeCallsPlugin | null> {
  // The native apps put `Capacitor` on the window before any page script runs. On the web it is not there,
  // and the bridge's code is not fetched for the asking: this runs as the page starts, and a file fetched
  // then can arrive in the moment before the service worker is in charge and be missing from what it keeps
  // for offline (up-flow FL-6).
  const bridge = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (!bridge?.isNativePlatform?.()) return null;
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("UpCalls")) return null;
  return registerPlugin<NativeCallsPlugin>("UpCalls");
}
