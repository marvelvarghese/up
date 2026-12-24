"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Lock, Mic, Pause, Play, SendHorizontal, Square, Trash2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { MAX_VOICE_MS, formatDuration } from "@/lib/up/attachments";
import { encodeWaveform, levelOf, waveformBars } from "@/lib/up/media/waveform";
import { BAR_COUNT, WaveBars } from "./voice";

export type VoicePhase = "idle" | "recording" | "paused" | "review";

export interface RecordedNote {
  blob: Blob;
  durationMs: number;
  /** Its shape, base64 (MD-4); absent when the browser gave no loudness. */
  waveform?: string;
  /** An object URL to listen to it before sending. */
  url: string;
}

export interface VoiceNoteRecorder {
  supported: boolean;
  phase: VoicePhase;
  /** Recording goes on without a finger on the button. */
  locked: boolean;
  elapsedMs: number;
  /** The latest loudness readings, each 0..1, oldest first: the live meter. */
  levels: number[];
  recorded: RecordedNote | null;
  /** Ask for the microphone and start. `locked` false: held, until `lock()` or the button is let go. */
  start(locked: boolean): Promise<void>;
  lock(): void;
  pause(): void;
  resume(): void;
  /** Stop and keep the note to listen to. */
  stop(): Promise<RecordedNote | null>;
  /** Throw away what is being recorded or reviewed. */
  cancel(): void;
  /** Hand the note over for sending and go back to idle. Stops first when still recording. */
  take(): Promise<RecordedNote | null>;
}

const LIVE_BARS = 28;
const SAMPLE_MS = 60;

type AudioContextCtor = typeof AudioContext;

/**
 * Record a voice note (up-media MD-4): MediaRecorder for the sound, a Web
 * Audio analyser for the loudness, which is both the live meter and the
 * note's waveform. Pausing does not count towards the length.
 */
export function useVoiceNote(): VoiceNoteRecorder {
  const [phase, setPhase] = React.useState<VoicePhase>("idle");
  const [locked, setLocked] = React.useState(false);
  const [elapsedMs, setElapsed] = React.useState(0);
  const [levels, setLevels] = React.useState<number[]>([]);
  const [recorded, setRecorded] = React.useState<RecordedNote | null>(null);

  const recorder = React.useRef<MediaRecorder | null>(null);
  const chunks = React.useRef<Blob[]>([]);
  const samples = React.useRef<number[]>([]);
  // `source` is held on purpose: Firefox lets go of a stream's source node that nothing refers to, and the meter goes silent.
  const audio = React.useRef<{ context: AudioContext; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buffer: Uint8Array<ArrayBuffer> } | null>(null);
  const timer = React.useRef<ReturnType<typeof setInterval> | null>(null);
  /** Time recorded before the current stretch, and when the current stretch began (null while paused). */
  const clock = React.useRef<{ before: number; since: number | null }>({ before: 0, since: null });
  const kept = React.useRef<RecordedNote | null>(null);
  const stopRef = React.useRef<() => Promise<RecordedNote | null>>(async () => null);
  /** Whether the recording is (to be) hands-free: decided by the press, which can end before the microphone is granted. */
  const wantLocked = React.useRef(false);

  const supported = typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const elapsed = () => clock.current.before + (clock.current.since === null ? 0 : Date.now() - clock.current.since);

  const release = React.useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    recorder.current?.stream.getTracks().forEach((track) => track.stop());
    recorder.current = null;
    void audio.current?.context.close().catch(() => undefined);
    audio.current = null;
  }, []);

  const forget = React.useCallback(() => {
    if (kept.current) URL.revokeObjectURL(kept.current.url);
    kept.current = null;
    setRecorded(null);
  }, []);

  const reset = React.useCallback(() => {
    release();
    setPhase("idle");
    setLocked(false);
    setElapsed(0);
    setLevels([]);
    samples.current = [];
    clock.current = { before: 0, since: null };
  }, [release]);

  React.useEffect(
    () => () => {
      const active = recorder.current;
      if (active && active.state !== "inactive") active.stop();
      release();
      if (kept.current) URL.revokeObjectURL(kept.current.url);
    },
    [release],
  );

  const tick = React.useCallback(() => {
    const now = elapsed();
    setElapsed(now);
    const meter = audio.current;
    if (meter && clock.current.since !== null) {
      // A context made after the microphone's prompt can start suspended (no gesture behind it any more).
      if (meter.context.state === "suspended") void meter.context.resume().catch(() => undefined);
      meter.analyser.getByteTimeDomainData(meter.buffer);
      const level = levelOf(meter.buffer);
      samples.current.push(level);
      setLevels(samples.current.slice(-LIVE_BARS));
    }
    if (now >= MAX_VOICE_MS) void stopRef.current();
  }, []);

  const start = React.useCallback(
    async (lockNow: boolean) => {
      if (recorder.current) return;
      forget();
      wantLocked.current = lockNow;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported?.(m));
      const next = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      samples.current = [];
      next.ondataavailable = (event) => event.data.size > 0 && chunks.current.push(event.data);
      next.start(250);
      recorder.current = next;
      try {
        const Ctor: AudioContextCtor | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
        if (Ctor) {
          const context = new Ctor();
          void context.resume().catch(() => undefined);
          const analyser = context.createAnalyser();
          analyser.fftSize = 512;
          const source = context.createMediaStreamSource(stream);
          source.connect(analyser);
          audio.current = { context, source, analyser, buffer: new Uint8Array(new ArrayBuffer(analyser.fftSize)) };
        }
      } catch {
        audio.current = null; // No meter: the note is still recorded, and goes without a shape.
      }
      clock.current = { before: 0, since: Date.now() };
      setElapsed(0);
      setLevels([]);
      setLocked(wantLocked.current);
      setPhase("recording");
      timer.current = setInterval(tick, SAMPLE_MS);
    },
    [forget, tick],
  );

  const pause = React.useCallback(() => {
    const active = recorder.current;
    if (!active || active.state !== "recording") return;
    active.pause();
    clock.current = { before: elapsed(), since: null };
    setElapsed(clock.current.before);
    setPhase("paused");
  }, []);

  const resume = React.useCallback(() => {
    const active = recorder.current;
    if (!active || active.state !== "paused") return;
    active.resume();
    clock.current = { before: clock.current.before, since: Date.now() };
    setPhase("recording");
  }, []);

  const stop = React.useCallback(async (): Promise<RecordedNote | null> => {
    const active = recorder.current;
    if (!active) return kept.current;
    const durationMs = Math.min(MAX_VOICE_MS, elapsed());
    const done = new Promise<void>((resolve) => (active.onstop = () => resolve()));
    if (active.state !== "inactive") active.stop();
    await done;
    const type = (active.mimeType || "audio/webm").split(";")[0]!;
    const blob = new Blob(chunks.current, { type });
    const waveform = encodeWaveform(samples.current);
    reset();
    if (blob.size === 0) return null;
    const note: RecordedNote = { blob, durationMs, ...(waveform ? { waveform } : {}), url: URL.createObjectURL(blob) };
    kept.current = note;
    setRecorded(note);
    setElapsed(durationMs);
    setPhase("review");
    return note;
  }, [reset]);
  stopRef.current = stop;

  const cancel = React.useCallback(() => {
    const active = recorder.current;
    if (active) {
      active.onstop = null;
      if (active.state !== "inactive") active.stop();
    }
    forget();
    reset();
  }, [forget, reset]);

  const take = React.useCallback(async (): Promise<RecordedNote | null> => {
    const note = recorder.current ? await stop() : kept.current;
    // The sender keeps the bytes; the URL was only for listening.
    if (note) URL.revokeObjectURL(note.url);
    kept.current = null;
    setRecorded(null);
    reset();
    return note;
  }, [reset, stop]);

  const lock = React.useCallback(() => {
    wantLocked.current = true;
    setLocked(true);
  }, []);

  return { supported, phase, locked, elapsedMs, levels, recorded, start, lock, pause, resume, stop, cancel, take };
}

const iconButton =
  "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-black/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/10 wide:h-9 wide:w-9";

/**
 * What the composer shows in place of the text field while a note is being
 * recorded or listened to: discard, the timer and the live level (or the
 * finished note with play and its shape), pause, and stop-to-listen.
 */
export function VoiceBar({ voice }: { voice: VoiceNoteRecorder }) {
  const review = voice.phase === "review" && voice.recorded;
  return (
    <div
      className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-[1.375rem] bg-up-row ps-1 pe-2 text-sm wide:min-h-10"
      data-testid="voice-recording"
      data-phase={voice.phase}
      data-locked={voice.locked ? "true" : "false"}
    >
      <button type="button" onClick={voice.cancel} aria-label={t("voiceRecorder.discardVoiceMessage")} data-testid="voice-cancel" className={iconButton}>
        <Trash2 className="h-5 w-5" />
      </button>
      {review ? (
        <ReviewPlayer note={review} />
      ) : (
        <>
          <span
            className={cn("h-2.5 w-2.5 shrink-0 rounded-full bg-destructive", voice.phase === "recording" && "animate-pulse", voice.phase === "paused" && "opacity-40")}
            aria-hidden
          />
          <span className="shrink-0 tabular-nums" role="timer" aria-label={t("voiceRecorder.recordingTime")} data-testid="voice-timer">
            {formatDuration(voice.elapsedMs)}
          </span>
          <LiveLevel levels={voice.levels} paused={voice.phase === "paused"} />
          {voice.locked ? (
            <>
              <button
                type="button"
                onClick={voice.phase === "paused" ? voice.resume : voice.pause}
                aria-label={voice.phase === "paused" ? t("voiceRecorder.resumeRecording") : t("voiceRecorder.pauseRecording")}
                data-testid="voice-pause"
                className={iconButton}
              >
                {voice.phase === "paused" ? <Mic className="h-5 w-5 text-destructive" /> : <Pause className="h-5 w-5" />}
              </button>
              <button type="button" onClick={() => void voice.stop()} aria-label={t("voiceRecorder.stopAndListen")} data-testid="voice-stop" className={iconButton}>
                <Square className="h-4 w-4 fill-current" />
              </button>
            </>
          ) : (
            <span className="shrink-0 pe-1 text-xs text-muted-foreground" data-testid="voice-hold-hint">
              {t("voiceRecorder.releaseToSend")}
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** The loudness of the last moments, newest on the right. */
function LiveLevel({ levels, paused }: { levels: readonly number[]; paused: boolean }) {
  const latest = levels[levels.length - 1] ?? 0;
  return (
    <div
      className={cn("flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden px-1", paused && "opacity-40")}
      role="meter"
      aria-label={t("voiceRecorder.microphoneLevel")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(latest * 100)}
      data-testid="voice-level"
      data-samples={levels.length}
    >
      {levels.map((level, i) => (
        <span key={i} aria-hidden className="w-[3px] shrink-0 rounded-full bg-up-accent" style={{ height: `${Math.max(12, Math.round(level * 100))}%` }} />
      ))}
    </div>
  );
}

/** Listen to the note before sending it: its own small player, apart from the thread's. */
function ReviewPlayer({ note }: { note: RecordedNote }) {
  const audio = React.useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = React.useState(false);
  const [positionMs, setPosition] = React.useState(0);
  const bars = React.useMemo(() => waveformBars(note.waveform, BAR_COUNT), [note.waveform]);

  React.useEffect(() => {
    const element = new Audio(note.url);
    audio.current = element;
    const sync = () => {
      setPlaying(!element.paused && !element.ended);
      setPosition(Math.round(element.currentTime * 1000));
    };
    const events = ["play", "pause", "ended", "timeupdate"] as const;
    for (const name of events) element.addEventListener(name, sync);
    return () => {
      for (const name of events) element.removeEventListener(name, sync);
      element.pause();
      audio.current = null;
    };
  }, [note.url]);

  const length = Math.max(1, note.durationMs);
  const fraction = Math.min(1, positionMs / length);
  const left = formatDuration(Math.max(0, note.durationMs - positionMs));
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const element = audio.current;
          if (!element) return;
          if (element.paused) void element.play().catch(() => undefined);
          else element.pause();
        }}
        aria-label={playing ? t("voiceRecorder.pause") : t("voiceRecorder.listenBeforeSending")}
        data-testid="voice-review-play"
        className={iconButton}
      >
        {playing ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
      </button>
      <WaveBars
        bars={bars}
        fraction={fraction}
        label={t("voiceRecorder.recordedVoiceMessagePosition")}
        valueText={t("voice.left", { time: left })}
        testid="voice-review-wave"
        className="flex-1"
        onSeek={(next) => {
          const element = audio.current;
          if (!element) return;
          element.currentTime = (next * note.durationMs) / 1000;
          setPosition(Math.round(next * note.durationMs));
        }}
      />
      <span className="shrink-0 ps-1 tabular-nums text-muted-foreground" data-testid="voice-review-time">
        {left}
      </span>
    </>
  );
}

/** How long a press must last to count as "held" rather than a tap. */
export const HOLD_MS = 350;
/** How far up the finger slides to lock a held recording. */
export const LOCK_SLIDE_PX = 56;

/**
 * The composer's round button for voice: a tap starts a hands-free
 * recording; pressing and holding records until the button is let go, which
 * sends, unless the finger slides up to the lock first. While a note is
 * recording hands-free or being listened to, the button sends it.
 */
export function VoiceButton({
  voice,
  disabled,
  onSend,
  onError,
}: {
  voice: VoiceNoteRecorder;
  disabled?: boolean;
  onSend: () => void;
  /** The microphone could not be used; the error says why (refused, none there, in use). */
  onError: (error: unknown) => void;
}) {
  const press = React.useRef<{ at: number; y: number; id: number } | null>(null);
  // The click that ends the press that started a recording is not a press of "send". It can arrive after the
  // recorder has started (Firefox delivers it in a later task than the pointer's release), when the button already
  // reads "Send": without this, a tap would send an empty note at once.
  const ownClick = React.useRef<{ pending: boolean; timer: ReturnType<typeof setTimeout> | null }>({ pending: false, timer: null });
  const expectOwnClick = (pending: boolean) => {
    if (ownClick.current.timer !== null) clearTimeout(ownClick.current.timer);
    ownClick.current = { pending, timer: pending ? setTimeout(() => (ownClick.current = { pending: false, timer: null }), 700) : null };
  };
  React.useEffect(() => () => expectOwnClick(false), []);
  /** The pointer whose press started the recording, until it is let go (it may have slid to the lock meanwhile). */
  const began = React.useRef<number | null>(null);
  const begin = (lockNow: boolean) => voice.start(lockNow).catch(onError);
  const sending = voice.phase !== "idle" && (voice.locked || voice.phase === "review");
  const held = voice.phase === "recording" && !voice.locked;

  return (
    <span className="relative shrink-0">
      {held && (
        <span
          className="absolute bottom-full left-1/2 mb-2 grid h-11 w-11 -translate-x-1/2 place-items-center rounded-full border bg-up-pane text-muted-foreground shadow-md"
          data-testid="voice-lock"
          aria-hidden
        >
          <Lock className="h-4 w-4" />
        </span>
      )}
      <button
        type="button"
        disabled={disabled}
        aria-label={sending ? t("voiceRecorder.sendVoiceMessage") : held ? t("voiceRecorder.recordingReleaseToSendSlideUp") : t("voiceRecorder.recordAVoiceMessage")}
        data-testid={sending ? "voice-send" : "voice-record"}
        onPointerDown={(event) => {
          expectOwnClick(false);
          if (voice.phase !== "idle" || event.button !== 0) return;
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            // Not a pointer the browser can capture: the press still records, it only cannot follow a slide off the button.
          }
          press.current = { at: Date.now(), y: event.clientY, id: event.pointerId };
          began.current = event.pointerId;
          void begin(false);
        }}
        onPointerMove={(event) => {
          const down = press.current;
          if (!down || down.id !== event.pointerId || voice.locked) return;
          if (down.y - event.clientY >= LOCK_SLIDE_PX) {
            press.current = null;
            voice.lock();
          }
        }}
        onPointerUp={(event) => {
          if (began.current === event.pointerId) {
            began.current = null;
            expectOwnClick(true);
          }
          const down = press.current;
          if (!down || down.id !== event.pointerId) return;
          press.current = null;
          // A tap, or let go before the microphone was granted: carry on hands-free.
          if (Date.now() - down.at < HOLD_MS || voice.phase === "idle") voice.lock();
          else onSend();
        }}
        onPointerCancel={() => {
          if (press.current) voice.lock();
          press.current = null;
          began.current = null;
        }}
        onClick={(event) => {
          if (ownClick.current.pending) return expectOwnClick(false);
          // The keyboard (and assistive technology) has no "hold": Enter or Space starts hands-free.
          if (event.detail === 0 && voice.phase === "idle") void begin(true);
          else if (sending && !press.current) onSend();
        }}
        onContextMenu={(event) => event.preventDefault()}
        className="grid h-11 w-11 touch-none select-none place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95 disabled:opacity-50 wide:h-10 wide:w-10"
      >
        {sending ? <SendHorizontal className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
      </button>
    </span>
  );
}
