"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
import * as React from "react";
import { AlertTriangle, Loader2, Pause, Play } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDuration, type AttachmentRef } from "@/lib/up/attachments";
import { goneText } from "@/lib/up/actions/gone";
import { noteProgress, voiceFileName, VoicePlayback, type PlaybackState } from "@/lib/up/media/voice-playback";
import { waveformBars } from "@/lib/up/media/waveform";
import { useAttachmentCache } from "../attachments";
import { usePrefetch } from "./auto-load";

let shared: VoicePlayback | null = null;

/** The app's one voice player (see voice-playback.ts for why there is one). Browser only. */
export function voicePlayback(): VoicePlayback {
  if (!shared) {
    const audio = new Audio();
    audio.preload = "auto";
    let storage: Storage | undefined;
    try {
      storage = window.localStorage;
    } catch {
      storage = undefined;
    }
    shared = new VoicePlayback({
      audio,
      storage,
      // The next voice note below this one in the thread that is on screen.
      nextOf: (id) => {
        const notes = Array.from(document.querySelectorAll<HTMLElement>("[data-voice-id]"));
        const at = notes.findIndex((node) => node.dataset.voiceId === id);
        return at === -1 ? null : (notes[at + 1]?.dataset.voiceId ?? null);
      },
    });
  }
  return shared;
}

const IDLE: PlaybackState = { currentId: null, status: "idle", problem: null, positionMs: 0, durationMs: null, rate: 1 };

export function usePlaybackState(): PlaybackState {
  const [playback, setPlayback] = React.useState<VoicePlayback | null>(null);
  React.useEffect(() => setPlayback(voicePlayback()), []);
  return React.useSyncExternalStore(
    playback ? playback.subscribe : noSubscription,
    () => (playback ? playback.getState() : IDLE),
    () => IDLE,
  );
}
const noSubscription = () => () => undefined;

export const BAR_COUNT = 40;

/**
 * A note's shape as bars, the played part in the accent colour. It is a
 * slider: a press or a drag moves to that place, and so do the arrow keys.
 */
export function WaveBars({
  bars,
  fraction,
  onSeek,
  label,
  valueText,
  className,
  testid = "voice-wave",
}: {
  bars: readonly number[];
  /** 0..1 played. */
  fraction: number;
  onSeek?: (fraction: number) => void;
  label: string;
  valueText: string;
  className?: string;
  testid?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const at = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  };
  return (
    <div
      ref={ref}
      // Sound runs left to right in every language, as in the phone's own player.
      dir="ltr"
      role="slider"
      tabIndex={onSeek ? 0 : -1}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      aria-valuetext={valueText}
      aria-disabled={onSeek ? undefined : true}
      data-testid={testid}
      data-fraction={fraction.toFixed(2)}
      className={cn(
        "flex h-8 min-w-0 touch-none items-center gap-[2px] rounded outline-none focus-visible:ring-2 focus-visible:ring-up-accent",
        onSeek && "cursor-pointer",
        className,
      )}
      onPointerDown={(event) => {
        if (!onSeek) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onSeek(at(event.clientX));
      }}
      onPointerMove={(event) => {
        if (onSeek && event.buttons === 1 && event.currentTarget.hasPointerCapture?.(event.pointerId)) onSeek(at(event.clientX));
      }}
      onKeyDown={(event) => {
        if (!onSeek) return;
        const step = event.key === "ArrowRight" ? 0.05 : event.key === "ArrowLeft" ? -0.05 : event.key === "Home" ? -1 : event.key === "End" ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        onSeek(Math.min(1, Math.max(0, fraction + step)));
      }}
    >
      {bars.map((height, i) => (
        <span
          key={i}
          aria-hidden
          className={cn("min-w-[2px] flex-1 rounded-full", (i + 0.5) / bars.length <= fraction ? "bg-up-accent" : "bg-current opacity-30")}
          style={{ height: `${Math.max(10, Math.round(height * 100))}%` }}
        />
      ))}
    </div>
  );
}

const roundButton =
  "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95";

/**
 * A voice note in the thread (up-media MD-4): play and pause, its shape as a
 * seekable line of bars, the time left, and the speed. The file is fetched
 * when it is first played, not when the bubble appears.
 */
export function VoiceAttachment({ attachment }: { attachment: AttachmentRef }) {
  const cache = useAttachmentCache();
  const state = usePlaybackState();
  const id = attachment.digest;
  const durationMs = attachment.durationMs ?? 0;
  const latest = React.useRef({ attachment, cache });
  latest.current = { attachment, cache };
  // Ahead of the first press, when the auto-download setting allows voice notes (MD-6).
  usePrefetch(attachment);

  React.useEffect(
    () =>
      voicePlayback().register({
        id,
        durationMs,
        load: () => {
          const now = latest.current;
          return now.cache ? now.cache.url(now.attachment) : Promise.reject(new Error("no cache"));
        },
      }),
    [id, durationMs],
  );

  const progress = noteProgress(state, id, durationMs);
  /** Hand the decrypted file to the browser's downloads, for a player that can open it. */
  const save = () => {
    const now = latest.current;
    void now.cache
      ?.url(now.attachment)
      .then((url) => {
        const link = document.createElement("a");
        link.href = url;
        link.download = voiceFileName(now.attachment.mime);
        link.click();
      })
      .catch(() => undefined);
  };
  const bars = React.useMemo(() => waveformBars(attachment.waveform, BAR_COUNT), [attachment.waveform]);
  const playing = progress.status === "playing";
  const time = formatDuration(progress.active ? progress.remainingMs : durationMs);
  return (
    <div
      className="mb-1 flex w-[min(250px,60vw)] items-center gap-2.5 pe-4"
      data-testid="bubble-voice"
      data-voice-id={id}
      data-state={progress.status}
      data-shape={attachment.waveform ? "own" : "flat"}
    >
      <button
        type="button"
        onClick={() => void voicePlayback().toggle(id)}
        aria-label={playing ? t("voice.pauseVoiceMessage") : t("voice.playVoiceMessage")}
        data-testid="voice-play"
        className={roundButton}
      >
        {progress.status === "loading" ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : progress.status === "error" ? (
          <AlertTriangle className="h-5 w-5" />
        ) : playing ? (
          <Pause className="h-5 w-5 fill-current" />
        ) : (
          <Play className="h-5 w-5 translate-x-px fill-current" />
        )}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <WaveBars
          bars={bars}
          fraction={progress.fraction}
          onSeek={(fraction) => void voicePlayback().seek(id, fraction)}
          label={t("voice.voiceMessagePosition")}
          valueText={t("voice.left", { time })}
          className="w-full"
        />
        <div className="flex items-center gap-2 text-[11px] leading-none text-muted-foreground">
          <span className="tabular-nums" data-testid="voice-time" aria-label={progress.active ? t("voice.left", { time }) : t("voice.voiceMessage", { time })}>
            {time}
          </span>
          {progress.status === "error" && (
            <span role="alert" data-testid="voice-error" data-problem={state.problem ?? "fetch"} className="min-w-0 leading-tight">
              {state.problem === "gone" ? (
                <span data-testid="attachment-gone">{goneText()}</span>
              ) : state.problem === "format" ? (
                <>
                  {/* Recorded in a format this device has no player for (MP4/AAC from Safari, WebM/Opus from the others). */}
                  {rich("voice.cantPlay", {
                    a: (words) => (
                      <button type="button" onClick={save} data-testid="voice-save" className="font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {words}
                      </button>
                    ),
                  })}
                </>
              ) : (
                t("voice.couldntPlay")
              )}
            </span>
          )}
          <button
            type="button"
            onClick={() => voicePlayback().cycleRate()}
            aria-label={t("voice.playbackSpeedChange", { rate: state.rate })}
            data-testid="voice-rate"
            className="relative ms-auto h-6 min-w-[2.5rem] rounded-full bg-black/10 px-2 text-[11px] font-semibold tabular-nums text-foreground outline-none after:absolute after:-inset-2 after:content-[''] hover:bg-black/15 focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/15 dark:hover:bg-white/20"
          >
            {state.rate}×
          </button>
        </div>
      </div>
    </div>
  );
}
