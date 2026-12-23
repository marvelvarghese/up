"use client";

import * as React from "react";
import { useSession } from "@/lib/session";
import type { CallManager, CallView } from "@/lib/up/calls/call-manager";
import { clearCallNotifications, followCallIntent, followWebCallActions } from "@/lib/up/calls/intent";
import { bindNativeCalls, nativeCallsPlugin, type NativeCallBinding, type NativeCallsPlugin } from "@/lib/up/calls/native";
import { readRelayOnlyPref } from "@/lib/up/calls/prefs";
import type { RelayInfo, RelaySource } from "@/lib/up/calls/relay";
import { startCalls } from "@/lib/up/calls/runtime";
import { callEndNeedsClosing } from "@/lib/up/calls/strings";
import { tonePlayer } from "@/lib/up/calls/tones";
import { webRtcAvailable, webRtcMediaLayer, type CallSink, type CameraFacing } from "@/lib/up/calls/webrtc";
import { useMessenger } from "../messenger-provider";
import { personName } from "@/lib/up/people";
import { usePeople, useWorkspace } from "../workspace-context";
import { CallScreen } from "./call-screen";

interface CallCtx {
  /** Null where this page cannot make calls. */
  calls: CallManager | null;
  /** The call on screen: the one this device is part of, or one that just ended. */
  call: CallView | null;
  /** Whether this server has a relay for calls, once a call or the settings page has asked; null before. */
  relay: RelayInfo["relay"] | null;
  /** Ask the server now whether it has a relay (the settings page, when "always relay" is on). */
  askRelay(): void;
  /** The native apps' loudspeaker switch (CL-4); null on the web, where the browser or the system routes the sound. */
  speaker: { on: boolean; set(on: boolean): void } | null;
}

const Ctx = React.createContext<CallCtx>({ calls: null, call: null, relay: null, askRelay: () => undefined, speaker: null });

/** How long "Call ended" stays before the screen goes by itself. */
const ENDED_LINGER_MS = 2_500;
/** How long after connecting the page has surely taken a waiting call's offer from its mailbox. */
const NATIVE_SETTLE_MS = 6_000;

/**
 * Calls for this device (up-calls): one call manager for as long as the
 * messenger lives, the element the other side is heard through, the ringing
 * sounds, and the call screen over whatever else is open. Mounted inside the
 * messenger provider.
 */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const { org, user } = useWorkspace();
  const { messenger, connection } = useMessenger();
  const { client } = useSession();
  const people = usePeople(org.id);
  const nameRef = React.useRef<(userId: string) => string>(() => "");
  nameRef.current = (userId) => {
    const person = people.data?.people.find((candidate) => candidate.userId === userId);
    return personName(person ?? { userId, displayName: null, email: null });
  };
  // The native apps' call integration (CL-4): the system's call screen, and the loudspeaker.
  const nativeRef = React.useRef<{ binding: NativeCallBinding; plugin: NativeCallsPlugin } | null>(null);
  const [speakerOn, setSpeakerOn] = React.useState<boolean | null>(null);
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [calls, setCalls] = React.useState<CallManager | null>(null);
  const [call, setCall] = React.useState<CallView | null>(null);
  const [relay, setRelay] = React.useState<RelayInfo["relay"] | null>(null);
  const relaySource = React.useRef<RelaySource | null>(null);
  // What the call screen shows: the other side's stream once admitted, and this side's own camera.
  const [remoteStream, setRemoteStream] = React.useState<MediaStream | null>(null);
  const [localVideo, setLocalVideo] = React.useState<{ stream: MediaStream; facing: CameraFacing } | null>(null);

  React.useEffect(() => {
    if (!messenger) return;
    // The other side is heard through this element, and only once the call manager has admitted it.
    const sink: CallSink = {
      attach(stream) {
        const element = audioRef.current;
        if (!element) return;
        element.srcObject = stream;
        void element.play().catch(() => undefined);
        setRemoteStream(stream);
      },
      detach() {
        if (audioRef.current) audioRef.current.srcObject = null;
        setRemoteStream(null);
      },
      local(stream, facing) {
        setLocalVideo(stream ? { stream, facing } : null);
      },
    };
    const started = startCalls({
      messenger,
      media: webRtcAvailable() ? webRtcMediaLayer({ sink }) : null,
      fetchRelay: () => clientRef.current.messaging.createCallRelayCredentials(org.id),
      relayOnly: () => readRelayOnlyPref(user.id),
    });
    if (!started) return;
    const tones = tonePlayer();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const off = started.calls.subscribe((event) => {
      if (event.type !== "call") return;
      const next = event.call;
      if (next.relay) setRelay(next.relay);
      if (next.phase === "incoming") clearCallNotifications();
      if (next.phase === "incoming") tones.play("ring");
      else if (next.phase === "outgoing") tones.play("ringback");
      else tones.stop();
      // A call that gave way to the other side's call at the same moment: that one takes the screen.
      if (next.phase === "ended" && next.end === "glare") return;
      setCall((shown) => (next.phase === "ended" && shown && shown.callId !== next.callId ? shown : next));
      if (next.phase === "ended" && !callEndNeedsClosing(next.end)) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          setCall((shown) => (shown && shown.callId === next.callId && shown.phase === "ended" ? null : shown));
        }, ENDED_LINGER_MS);
        timers.add(timer);
      }
    });
    setCalls(started.calls);
    relaySource.current = started.relay;
    // CL-4, the browser: an answer given on the "Incoming call" notification while Up was closed.
    const webIntent = followCallIntent(started.calls);
    const offWeb = followWebCallActions(webIntent);
    clearCallNotifications();
    // CL-4, the native apps: the system's call screen follows the call, and tells us what was pressed there.
    let gone = false;
    void nativeCallsPlugin()
      .then((plugin) => {
        if (!plugin || gone) return;
        nativeRef.current = { plugin, binding: bindNativeCalls({ calls: started.calls, plugin, nameOf: (userId) => nameRef.current(userId) }) };
        setSpeakerOn(false);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      offWeb();
      webIntent.stop();
      nativeRef.current?.binding.stop();
      nativeRef.current = null;
      setSpeakerOn(null);
      relaySource.current = null;
      off();
      for (const timer of timers) clearTimeout(timer);
      tones.stop();
      started.stop();
      setCalls(null);
      setCall(null);
      setRemoteStream(null);
      setLocalVideo(null);
    };
  }, [messenger, org.id, user.id]);

  // Once connected and caught up: if the app was woken for a call and none is ringing, the system's call screen goes.
  React.useEffect(() => {
    if (connection !== "open") return;
    const timer = setTimeout(() => nativeRef.current?.binding.settled(), NATIVE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [connection, calls]);

  // A call starts on the earpiece each time.
  const callId = call?.callId ?? null;
  React.useEffect(() => {
    if (nativeRef.current) setSpeakerOn(false);
  }, [callId]);
  const setSpeaker = React.useCallback((on: boolean) => {
    const native = nativeRef.current;
    if (!native) return;
    setSpeakerOn(on);
    void native.plugin.setSpeaker({ on }).catch(() => setSpeakerOn(!on));
  }, []);
  const speaker = React.useMemo(() => (speakerOn === null ? null : { on: speakerOn, set: setSpeaker }), [speakerOn, setSpeaker]);

  const askRelay = React.useCallback(() => {
    const source = relaySource.current;
    void source?.get().then((info) => {
      if (relaySource.current === source) setRelay(info.relay);
    });
  }, []);
  const value = React.useMemo(() => ({ calls, call, relay, askRelay, speaker }), [calls, call, relay, askRelay, speaker]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <audio ref={audioRef} autoPlay playsInline className="hidden" data-testid="call-audio" />
      {calls && call && (
        <CallScreen call={call} calls={calls} audio={audioRef} remoteStream={remoteStream} localVideo={localVideo} speaker={speaker} onClose={() => setCall(null)} />
      )}
    </Ctx.Provider>
  );
}

/** The call manager (null where calls are not available) and the call on screen. */
export function useCall(): CallCtx {
  return React.useContext(Ctx);
}
