"use client";

import * as React from "react";
import { LockKeyhole, Mic, MicOff, Phone, PhoneOff, Volume2, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import type { CallManager, CallView } from "@/lib/up/calls/call-manager";
import { CALL_STRINGS as S, callEndNeedsClosing, callStatusText, formatCallDuration } from "@/lib/up/calls/strings";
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
 * The call screen (up-calls CL-2): who, what is happening, and the buttons
 * for this moment of the call. It covers the app on a phone and sits as a
 * card over it on a wide screen; a call can be answered or hung up from
 * wherever the member is in Up.
 */
export function CallScreen({
  call,
  calls,
  audio,
  onClose,
}: {
  call: CallView;
  calls: CallManager;
  audio: React.RefObject<HTMLAudioElement | null>;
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
      className="fixed inset-0 z-50 grid place-items-center bg-background wide:bg-black/50 wide:p-6"
    >
      <div className="flex h-full w-full flex-col items-center justify-between gap-8 bg-up-pane px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(3rem,env(safe-area-inset-top))] wide:h-auto wide:max-w-sm wide:rounded-2xl wide:py-10 wide:shadow-xl">
        <div className="flex flex-col items-center gap-4 text-center">
          <PersonAvatar person={person} size="lg" className="h-28 w-28 text-3xl" />
          <h2 className="max-w-full truncate text-xl font-semibold" data-testid="call-name">
            {name}
          </h2>
          <p
            className={cn("max-w-xs text-sm text-muted-foreground", connected && "tabular-nums")}
            data-testid="call-status"
            role="status"
            aria-live="polite"
            aria-label={connected ? S.callDuration(elapsed) : undefined}
          >
            {callStatusText(call, elapsed)}
          </p>
          {connected && (
            <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="call-encrypted">
              <LockKeyhole className="h-3.5 w-3.5" aria-hidden />
              {S.encrypted}
            </p>
          )}
        </div>

        <div ref={primary} className="flex items-center justify-center gap-6" data-testid="call-controls">
          {call.phase === "incoming" ? (
            <>
              <RoundButton label={S.decline} testid="call-decline" tone="danger" onClick={() => calls.decline(call.callId)}>
                <PhoneOff aria-hidden />
              </RoundButton>
              <RoundButton label={S.accept} testid="call-accept" tone="accept" onClick={() => calls.accept(call.callId)}>
                <Phone aria-hidden />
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
              {outputs.length > 0 && (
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
