/**
 * Playing voice notes (up-media MD-4): ONE audio element for the whole app.
 *
 * One element, because a browser lets a page start sound only from a press,
 * and then lets THAT element go on playing: the next note in the chat can
 * start by itself when one ends only if it plays through the element the
 * member's press started. It also means two notes never play at once.
 *
 * Framework-free: the element and the order of notes are given, so the
 * rules run under Node with a stand-in.
 */

import { isGone } from "../actions/gone";

export const RATES = [1, 1.5, 2] as const;
export type Rate = (typeof RATES)[number];

/** The parts of an HTMLAudioElement this uses. */
export interface AudioLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  playbackRate: number;
  preservesPitch?: boolean;
  readonly paused: boolean;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
}

export interface VoiceNote {
  /** Unique among the notes on screen (the attachment's digest). */
  id: string;
  /** The note's length as its message says, for before the file is loaded. */
  durationMs: number;
  /** Fetch, check and decrypt the note; resolves to a URL the element can play. */
  load(): Promise<string>;
}

export type PlaybackProblem = "gone" | "fetch" | "format";

/** What a failed play() or a media element's error says: an unsupported source is the format's fault. */
function problemOfPlay(error: unknown): PlaybackProblem {
  return (error as { name?: unknown } | null)?.name === "NotSupportedError" ? "format" : "fetch";
}

export interface PlaybackState {
  /** The note that is playing, paused part-way, or loading. */
  currentId: string | null;
  status: "idle" | "loading" | "playing" | "paused" | "error";
  /**
   * Why the current note is in "error": its file is no longer on the server
   * ("gone"), it could not be fetched or opened ("fetch": pressing again
   * tries again), or this device cannot play what the other one recorded
   * ("format": Safari records MP4/AAC, Chrome and Firefox WebM/Opus).
   */
  problem: PlaybackProblem | null;
  positionMs: number;
  /** The loaded note's real length, when the element knows it. */
  durationMs: number | null;
  rate: Rate;
}

export interface PlaybackOptions {
  audio: AudioLike;
  /** The id of the note after `id` in the chat, or null: by default, none. */
  nextOf?: (id: string) => string | null;
  /** Where the chosen speed is kept between visits. */
  storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
}

const RATE_KEY = "up.voice.rate";

export function nextRate(rate: Rate): Rate {
  return RATES[(RATES.indexOf(rate) + 1) % RATES.length]!;
}

export class VoicePlayback {
  private readonly notes = new Map<string, VoiceNote>();
  private readonly listeners = new Set<() => void>();
  private state: PlaybackState;
  /** Guards a slow load against a newer press. */
  private turn = 0;

  constructor(private readonly options: PlaybackOptions) {
    let rate: Rate = 1;
    try {
      const stored = Number(options.storage?.getItem(RATE_KEY));
      if ((RATES as readonly number[]).includes(stored)) rate = stored as Rate;
    } catch {
      /* no storage: 1x */
    }
    this.state = { currentId: null, status: "idle", problem: null, positionMs: 0, durationMs: null, rate };
    const audio = options.audio;
    audio.addEventListener("timeupdate", () => this.sync());
    audio.addEventListener("durationchange", () => this.sync());
    audio.addEventListener("play", () => this.sync());
    audio.addEventListener("pause", () => this.sync());
    audio.addEventListener("ended", () => this.ended());
    audio.addEventListener("error", () => {
      // A file that was fetched, checked and opened, and that the element then refuses: it cannot play this format.
      if (this.state.currentId && this.state.status !== "loading") this.set({ status: "error", problem: "format" });
    });
  }

  getState = (): PlaybackState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** A note on screen makes itself known; the returned function takes it away again. */
  register(note: VoiceNote): () => void {
    this.notes.set(note.id, note);
    return () => {
      if (this.notes.get(note.id) !== note) return;
      this.notes.delete(note.id);
      if (this.state.currentId === note.id) this.stop();
    };
  }

  /** Play this note, or pause it if it is the one playing. */
  async toggle(id: string): Promise<void> {
    if (this.state.currentId === id && this.state.status === "playing") {
      this.options.audio.pause();
      return;
    }
    if (this.state.currentId === id && this.state.status === "paused") {
      await this.options.audio.play().catch((error: unknown) => this.set({ status: "error", problem: problemOfPlay(error) }));
      return;
    }
    await this.start(id, 0);
  }

  /** Jump to a place in a note (0..1). A note that is not the current one starts playing from there. */
  async seek(id: string, fraction: number): Promise<void> {
    const at = Math.min(1, Math.max(0, fraction));
    if (this.state.currentId !== id || this.state.status === "idle" || this.state.status === "error") {
      await this.start(id, at);
      return;
    }
    const audio = this.options.audio;
    const duration = this.lengthMs(id) / 1000;
    if (duration > 0) audio.currentTime = at * duration;
    this.sync();
  }

  /** 1x, then 1.5x, then 2x, then 1x again; remembered. */
  cycleRate(): Rate {
    const rate = nextRate(this.state.rate);
    this.options.audio.playbackRate = rate;
    try {
      this.options.storage?.setItem(RATE_KEY, String(rate));
    } catch {
      /* not remembered */
    }
    this.set({ rate });
    return rate;
  }

  stop(): void {
    this.turn++;
    this.options.audio.pause();
    this.set({ currentId: null, status: "idle", problem: null, positionMs: 0, durationMs: null });
  }

  private async start(id: string, fraction: number): Promise<void> {
    const note = this.notes.get(id);
    if (!note) return;
    const turn = ++this.turn;
    const audio = this.options.audio;
    audio.pause();
    this.set({ currentId: id, status: "loading", problem: null, positionMs: Math.round(fraction * note.durationMs), durationMs: null });
    let url: string;
    try {
      url = await note.load();
    } catch (error) {
      if (turn === this.turn) this.set({ status: "error", problem: isGone(error) ? "gone" : "fetch" });
      return;
    }
    if (turn !== this.turn) return;
    audio.src = url;
    audio.playbackRate = this.state.rate;
    if ("preservesPitch" in audio) audio.preservesPitch = true;
    if (fraction > 0 && note.durationMs > 0) audio.currentTime = (fraction * note.durationMs) / 1000;
    try {
      await audio.play();
      // Setting a source resets the speed in some engines.
      audio.playbackRate = this.state.rate;
    } catch (error) {
      if (turn === this.turn) this.set({ status: "error", problem: problemOfPlay(error) });
    }
  }

  private lengthMs(id: string): number {
    const real = this.options.audio.duration;
    if (Number.isFinite(real) && real > 0) return real * 1000;
    return this.notes.get(id)?.durationMs ?? 0;
  }

  private sync(): void {
    const id = this.state.currentId;
    if (!id || this.state.status === "loading" && this.options.audio.paused) return;
    const audio = this.options.audio;
    const real = audio.duration;
    this.set({
      status: this.state.status === "error" ? "error" : audio.paused ? "paused" : "playing",
      positionMs: Math.round(audio.currentTime * 1000),
      durationMs: Number.isFinite(real) && real > 0 ? Math.round(real * 1000) : null,
    });
  }

  /** A note finished: the next voice note in the chat follows it, if there is one. */
  private ended(): void {
    const id = this.state.currentId;
    if (!id) return;
    const next = this.options.nextOf?.(id) ?? null;
    if (next && this.notes.has(next)) void this.start(next, 0);
    else this.set({ currentId: null, status: "idle", problem: null, positionMs: 0, durationMs: null });
  }

  private set(patch: Partial<PlaybackState>): void {
    const next = { ...this.state, ...patch };
    const same = (Object.keys(next) as (keyof PlaybackState)[]).every((key) => next[key] === this.state[key]);
    if (same) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** What a note's bubble shows: where it is, and how much is left. */
export function noteProgress(state: PlaybackState, id: string, durationMs: number): { active: boolean; fraction: number; remainingMs: number; status: PlaybackState["status"] } {
  if (state.currentId !== id) return { active: false, fraction: 0, remainingMs: durationMs, status: "idle" };
  const length = state.durationMs ?? durationMs;
  const fraction = length > 0 ? Math.min(1, state.positionMs / length) : 0;
  return { active: true, fraction, remainingMs: Math.max(0, length - state.positionMs), status: state.status };
}

/** A name for a saved voice note, with the ending its format goes by. */
export function voiceFileName(mime: string): string {
  const kind = mime.split(";")[0]!.trim().toLowerCase();
  const ending = kind === "audio/mp4" || kind === "audio/aac" || kind === "audio/x-m4a" ? "m4a" : kind === "audio/ogg" ? "ogg" : kind === "audio/mpeg" ? "mp3" : "webm";
  return `voice-note.${ending}`;
}
