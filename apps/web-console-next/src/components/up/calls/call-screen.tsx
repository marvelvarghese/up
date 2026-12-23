"use client";

import * as React from "react";
import { LockKeyhole, Mic, MicOff, Phone, PhoneOff, PictureInPicture2, SwitchCamera, Video, VideoOff, Volume2, X } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import type { CallManager, CallView } from "@/lib/up/calls/call-manager";
import { CALL_STRINGS as S, callEndNeedsClosing, callStatusText, formatCallDuration } from "@/lib/up/calls/strings";
import type { CameraFacing } from "@/lib/up/calls/webrtc";
import { personName, type Person } from "@/lib/up/people";
import { PersonAvatar } from "../avatar";
import { usePeople, useWorkspace } from "../workspace-context";

/** The running time of a connected call, re-read every second. */
function useElapsed(connectedAt: number | null, running: boolean): string {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);
  return formatCallDuration(connectedAt === null ? 0 : (now - connectedAt) / 1000);
}

type SinkElement = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

/**
 * Where the call is heard. A browser that lets a page choose (`setSinkId`)
 * and has more than one output gets a list; elsewhere the system decides and
 * there is nothing to offer.
 */
function useAudioOutputs(audio: React.RefObject<HTMLAudioElement | null>, active: boolean) {
  const [outputs, setOutputs] = React.useState<MediaDeviceInfo[]>([]);
  const [current, setCurrent] = React.useState("");
  React.useEffect(() => {
    const element = audio.current as SinkElement | null;
    if (!active || !element || typeof element.setSinkId !== "function" || !navigator.mediaDevices?.enumerateDevices) return;
    let cancelled = false;
    const read = () =>
      void navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          if (!cancelled) setOutputs(devices.filter((device) => device.kind === "audiooutput" && device.deviceId));
        })
        .catch(() => undefined);
    read();
    navigator.mediaDevices.addEventListener?.("devicechange", read);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener?.("devicechange", read);
    };
  }, [audio, active]);
  const choose = React.useCallback(
    (deviceId: string) => {
      const element = audio.current as SinkElement | null;
      void element
        ?.setSinkId?.(deviceId)
        .then(() => setCurrent(deviceId))
        .catch(() => undefined);
    },
    [audio],
  );
  return { outputs: outputs.length > 1 ? outputs : [], current, choose };
}

/** How often a picture is checked for new frames, and how many checks with none before its stream is attached again. */
const STALL_CHECK_MS = 1_500;
const STALLED_CHECKS = 2;

/** A `<video>` that plays a stream. Always muted: a call's sound comes from the page's one audio element. */
function StreamVideo({ stream, label, testid, mirrored, className, videoRef }: {
  stream: MediaStream;
  label: string;
  testid: string;
  mirrored?: boolean;
  className?: string;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
}) {
  const own = React.useRef<HTMLVideoElement | null>(null);
  const ref = videoRef ?? own;
  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const show = () => {
      element.srcObject = stream;
      void element.play().catch(() => undefined);
    };
    show();
    // Some engines now and then stop drawing a live stream, after its first frames or before any, while its
    // clock runs on (seen in WebKit). If a live picture has shown no new frame for a few seconds, attach the
    // stream again. Frames are counted by the browser's own per-frame callback where there is one, so that a
    // picture that never drew is told apart from an engine that keeps no count; where there is none, by the
    // element's count, and an engine with neither is left alone.
    type FrameCounting = HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: () => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };
    const counted = element as FrameCounting;
    const byCallback = typeof counted.requestVideoFrameCallback === "function";
    let drawn = 0;
    let pending: number | null = null;
    const onFrame = () => {
      drawn += 1;
      pending = counted.requestVideoFrameCallback!(onFrame);
    };
    if (byCallback) pending = counted.requestVideoFrameCallback!(onFrame);
    let seen = -1;
    let still = 0;
    const watch = setInterval(() => {
      const live = stream.getVideoTracks().some((track) => track.readyState === "live" && track.enabled && !track.muted);
      const frames = byCallback ? drawn : (element.getVideoPlaybackQuality?.().totalVideoFrames ?? 0);
      if (!live || (!byCallback && !frames) || document.visibilityState !== "visible") {
        still = 0;
        seen = -1;
        return;
      }
      still = frames === seen ? still + 1 : 0;
      seen = frames;
      if (still >= STALLED_CHECKS) {
        still = 0;
        element.srcObject = null;
        show();
      }
    }, STALL_CHECK_MS);
    return () => {
      clearInterval(watch);
      if (pending !== null) counted.cancelVideoFrameCallback?.(pending);
      element.srcObject = null;
    };
  }, [ref, stream]);
  return <video ref={ref} muted autoPlay playsInline aria-label={label} data-testid={testid} className={cn(className, mirrored && "-scale-x-100")} />;
}

/** Whether this device may have a second camera to switch to: a phone or tablet, or a computer that lists more than one. */
function useCanSwitchCamera(active: boolean): boolean {
  const [can, setCan] = React.useState(false);
  React.useEffect(() => {
    if (!active) return setCan(false);
    if (navigator.maxTouchPoints > 0) return setCan(true);
    let cancelled = false;
    void navigator.mediaDevices
      ?.enumerateDevices?.()
      .then((devices) => {
        if (!cancelled) setCan(devices.filter((device) => device.kind === "videoinput").length > 1);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active]);
  return can;
}

function RoundButton({
  label,
  testid,
  tone = "neutral",
  pressed,
  onClick,
  children,
}: {
  label: string;
  testid: string;
  tone?: "neutral" | "accept" | "danger" | "active";
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-testid={testid}
      onClick={onClick}
      className={cn(
        "grid h-14 w-14 shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&_svg]:h-6 [&_svg]:w-6",
        tone === "neutral" && "bg-up-row text-foreground hover:bg-up-row/70",
        tone === "active" && "bg-foreground text-background",
        tone === "accept" && "bg-emerald-600 text-white hover:bg-emerald-700",
        tone === "danger" && "bg-red-600 text-white hover:bg-red-700",
      )}
    >
      {children}
    </button>
  );
}

/**
 * The call screen (up-calls CL-2, CL-3): who, what is happening, and the
 * buttons for this moment of the call. It covers the app on a phone and sits
 * as a card over it on a wide screen; a call can be answered or hung up from
 * wherever the member is in Up. With video, the other side's picture fills
 * the screen and one's own sits in a corner.
 */
export function CallScreen({
  call,
  calls,
  audio,
  remoteStream,
  localVideo,
  speaker,
  onClose,
}: {
  call: CallView;
  calls: CallManager;
  audio: React.RefObject<HTMLAudioElement | null>;
  /** The other side's stream, once the call manager has admitted it. */
  remoteStream: MediaStream | null;
  /** This side's camera, while it is on. */
  localVideo: { stream: MediaStream; facing: CameraFacing } | null;
  /** The native apps' loudspeaker switch; null on the web. */
  speaker: { on: boolean; set(on: boolean): void } | null;
  onClose: () => void;
}) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const person: Person = people.data?.people.find((candidate) => candidate.userId === call.peerUserId) ?? {
    userId: call.peerUserId,
    displayName: null,
    email: null,
    role: "viewer",
    joinedAt: "",
  };
  const name = personName(person);
  const connected = call.phase === "connected";
  const elapsed = useElapsed(call.connectedAt, connected);
  const { outputs, current, choose } = useAudioOutputs(audio, connected);
  const ended = call.phase === "ended";
  const explained = ended && callEndNeedsClosing(call.end);
  const primary = React.useRef<HTMLDivElement | null>(null);
  const { toast } = useToast();
  const live = call.phase === "outgoing" || call.phase === "connecting" || connected;
  // The other side's picture: only when they say their camera is on, and only once the call is verified and admitted.
  const theirVideo = connected && call.remoteVideo && remoteStream ? remoteStream : null;
  const myVideo = live && call.localVideo ? localVideo : null;
  const canSwitch = useCanSwitchCamera(Boolean(myVideo));
  const remoteRef = React.useRef<HTMLVideoElement | null>(null);
  const [canFloat, setCanFloat] = React.useState(false);
  React.useEffect(() => {
    setCanFloat(Boolean(theirVideo) && typeof document !== "undefined" && document.pictureInPictureEnabled === true);
  }, [theirVideo]);
  const toggleCamera = () => {
    const want = !call.localVideo;
    void calls.setVideo(call.callId, want).then((on) => {
      if (want && !on) toast({ kind: "error", title: S.noCamera });
    });
  };
  const float = () => {
    const element = remoteRef.current;
    if (!element) return;
    if (document.pictureInPictureElement === element) void document.exitPictureInPicture().catch(() => undefined);
    else void element.requestPictureInPicture?.().catch(() => undefined);
  };

  React.useEffect(() => {
    // The button most likely wanted next: Accept while it rings, otherwise the one that ends or closes.
    primary.current?.querySelector<HTMLButtonElement>('[data-testid="call-accept"], [data-testid="call-hangup"], [data-testid="call-close"]')?.focus();
  }, [call.callId, call.phase]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={S.screenLabel(name)}
      data-testid="call-screen"
      data-phase={call.phase}
      data-direction={call.direction}
      data-end={call.end ?? undefined}
      data-verified={call.verified ?? undefined}
      data-muted={call.muted ? "true" : "false"}
      data-local-video={call.localVideo ? "true" : "false"}
      data-remote-video={call.remoteVideo ? "true" : "false"}
      className="fixed inset-0 z-50 grid place-items-center bg-background wide:bg-black/50 wide:p-6"
    >
      <div
        className={cn(
          "relative flex h-full w-full flex-col items-center justify-between gap-8 overflow-hidden bg-up-pane px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(3rem,env(safe-area-inset-top))] wide:rounded-2xl wide:py-10 wide:shadow-xl",
          theirVideo || myVideo ? "wide:h-[min(80vh,40rem)] wide:max-w-3xl" : "wide:h-auto wide:max-w-sm",
          theirVideo && "bg-black text-white",
        )}
      >
        {theirVideo && (
          <StreamVideo stream={theirVideo} label={S.theirVideo(name)} testid="call-remote-video" videoRef={remoteRef} className="absolute inset-0 h-full w-full object-cover" />
        )}
        {myVideo && (
          <StreamVideo
            stream={myVideo.stream}
            label={S.yourVideo}
            testid="call-local-video"
            mirrored={myVideo.facing === "user"}
            className="absolute bottom-48 right-4 z-10 h-36 w-24 rounded-xl bg-black object-cover shadow-lg ring-1 ring-white/20 wide:bottom-32 wide:right-6 wide:h-32 wide:w-44"
          />
        )}
        <div className={cn("relative z-10 flex flex-col items-center gap-4 text-center", theirVideo && "rounded-xl bg-black/35 px-4 py-2 backdrop-blur-sm")}>
          {!theirVideo && <PersonAvatar person={person} size="lg" className="h-28 w-28 text-3xl" />}
          <h2 className={cn("max-w-full truncate font-semibold", theirVideo ? "text-base" : "text-xl")} data-testid="call-name">
            {name}
          </h2>
          <p
            className={cn("max-w-xs text-sm", theirVideo ? "text-white/85" : "text-muted-foreground", connected && "tabular-nums")}
            data-testid="call-status"
            role="status"
            aria-live="polite"
            aria-label={connected ? S.callDuration(elapsed) : undefined}
          >
            {callStatusText(call, elapsed)}
          </p>
          {connected && (
            <p className={cn("inline-flex items-center gap-1.5 text-xs", theirVideo ? "text-white/85" : "text-muted-foreground")} data-testid="call-encrypted">
              <LockKeyhole className="h-3.5 w-3.5" aria-hidden />
              {S.encrypted}
            </p>
          )}
        </div>

        <div ref={primary} className="relative z-10 flex flex-wrap items-center justify-center gap-3 wide:gap-6" data-testid="call-controls">
          {call.phase === "incoming" ? (
            <>
              <RoundButton label={S.decline} testid="call-decline" tone="danger" onClick={() => calls.decline(call.callId)}>
                <PhoneOff aria-hidden />
              </RoundButton>
              {call.media === "video" && (
                <RoundButton label={S.acceptVoiceOnly} testid="call-accept-voice" onClick={() => calls.accept(call.callId, { video: false })}>
                  <Phone aria-hidden />
                </RoundButton>
              )}
              <RoundButton label={S.accept} testid="call-accept" tone="accept" onClick={() => calls.accept(call.callId)}>
                {call.media === "video" ? <Video aria-hidden /> : <Phone aria-hidden />}
              </RoundButton>
            </>
          ) : ended ? (
            explained && (
              <RoundButton label={S.close} testid="call-close" onClick={onClose}>
                <X aria-hidden />
              </RoundButton>
            )
          ) : (
            <>
              <RoundButton
                label={call.muted ? S.unmute : S.mute}
                testid="call-mute"
                tone={call.muted ? "active" : "neutral"}
                pressed={call.muted}
                onClick={() => calls.setMuted(call.callId, !call.muted)}
              >
                {call.muted ? <MicOff aria-hidden /> : <Mic aria-hidden />}
              </RoundButton>
              <RoundButton
                label={call.localVideo ? S.cameraOff : S.cameraOn}
                testid="call-camera"
                tone={call.localVideo ? "active" : "neutral"}
                pressed={call.localVideo}
                onClick={toggleCamera}
              >
                {call.localVideo ? <Video aria-hidden /> : <VideoOff aria-hidden />}
              </RoundButton>
              {myVideo && canSwitch && (
                <RoundButton label={S.switchCamera} testid="call-switch-camera" onClick={() => void calls.switchCamera(call.callId)}>
                  <SwitchCamera aria-hidden />
                </RoundButton>
              )}
              {canFloat && (
                <RoundButton label={S.pictureInPicture} testid="call-pip" onClick={float}>
                  <PictureInPicture2 aria-hidden />
                </RoundButton>
              )}
              {speaker && (
                <RoundButton
                  label={speaker.on ? S.speakerOn : S.speaker}
                  testid="call-loudspeaker"
                  tone={speaker.on ? "active" : "neutral"}
                  pressed={speaker.on}
                  onClick={() => speaker.set(!speaker.on)}
                >
                  <Volume2 aria-hidden />
                </RoundButton>
              )}
              {!speaker && outputs.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={S.audioOutput}
                      title={S.audioOutput}
                      data-testid="call-speaker"
                      className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-up-row text-foreground outline-none hover:bg-up-row/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    >
                      <Volume2 className="h-6 w-6" aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" data-testid="call-outputs">
                    {outputs.map((output) => (
                      <DropdownMenuItem
                        key={output.deviceId}
                        data-testid="call-output"
                        data-current={(current || "default") === output.deviceId ? "true" : undefined}
                        onSelect={() => choose(output.deviceId)}
                      >
                        {output.label || S.defaultOutput}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <RoundButton label={call.phase === "outgoing" ? S.cancel : S.hangUp} testid="call-hangup" tone="danger" onClick={() => calls.hangup(call.callId)}>
                <PhoneOff aria-hidden />
              </RoundButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
