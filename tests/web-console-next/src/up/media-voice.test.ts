import { validateAttachmentRef, type AttachmentRef } from "@web-console-next/lib/up/attachments";
import { AttachmentGone } from "@web-console-next/lib/up/actions/gone";
import { RATES, VoicePlayback, nextRate, noteProgress, voiceFileName, type AudioLike, type VoiceNote } from "@web-console-next/lib/up/media/voice-playback";
import { WAVEFORM_BARS, encodeWaveform, levelOf, reduceWaveform, validateWaveform, waveformBars } from "@web-console-next/lib/up/media/waveform";
import { decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";

// up-media MD-4: a voice note's shape, and the rules of playing notes: one
// at a time, at the chosen speed, the next one following. The recorder and
// the player's screen are in e2e/media-voice.spec.ts.

describe("MD-4 the waveform", () => {
  it("is at most 64 bars, the loudest of each stretch, scaled to the loudest bar", () => {
    const samples: number[] = Array.from({ length: 640 }, (_, i) => (i < 320 ? 0.1 : 0.4));
    samples[5] = 0.2;
    const bars = reduceWaveform(samples);
    expect(bars).toHaveLength(WAVEFORM_BARS);
    expect(bars[0]).toBe(128); // 0.2 of a loudest 0.4
    expect(bars[1]).toBe(64);
    expect(bars[63]).toBe(255);
    // A short note has a bar per sample.
    expect([...reduceWaveform([0.5, 1, 0.25])]).toEqual([128, 255, 64]);
    expect(reduceWaveform([])).toHaveLength(0);
  });

  it("does not blow near-silence up into noise", () => {
    const bars = reduceWaveform(Array.from({ length: 100 }, () => 0.001));
    expect(Math.max(...bars)).toBeLessThan(20);
  });

  it("round-trips through base64, and is checked on the way in", () => {
    const encoded = encodeWaveform(Array.from({ length: 300 }, (_, i) => Math.abs(Math.sin(i / 20))))!;
    expect(validateWaveform(encoded)).toBe(encoded);
    expect(Buffer.from(encoded, "base64")).toHaveLength(WAVEFORM_BARS);
    expect(encodeWaveform([])).toBeUndefined();
    for (const bad of ["", "not base64!!", "AAA", Buffer.alloc(65).toString("base64"), 12, null, undefined, ["AAAA"]]) {
      expect(validateWaveform(bad)).toBeUndefined();
    }
    expect(validateWaveform(Buffer.alloc(1, 9).toString("base64"))).toBeDefined();
  });

  it("is drawn with as many bars as there is room for; a note without one is a flat line", () => {
    const encoded = Buffer.from([0, 255, 0, 255]).toString("base64");
    expect(waveformBars(encoded, 4)).toEqual([0, 1, 0, 1]);
    expect(waveformBars(encoded, 2)).toEqual([1, 1]);
    expect(waveformBars(encoded, 8)).toEqual([0, 0, 1, 1, 0, 0, 1, 1]);
    const flat = waveformBars(undefined, 40);
    expect(flat).toHaveLength(40);
    expect(new Set(flat).size).toBe(1);
    expect(waveformBars("garbage!", 10)).toEqual(waveformBars(undefined, 10));
  });

  it("measures loudness from an analyser's samples: silence is 0, a full swing is 1", () => {
    expect(levelOf(new Uint8Array(256).fill(128))).toBe(0);
    expect(levelOf(Uint8Array.from({ length: 256 }, (_, i) => (i % 2 ? 255 : 0)))).toBe(1);
    const quiet = levelOf(Uint8Array.from({ length: 256 }, (_, i) => 128 + Math.round(13 * Math.sin(i / 4))));
    expect(quiet).toBeGreaterThan(0.1);
    expect(quiet).toBeLessThan(0.4);
    expect(levelOf(new Uint8Array(0))).toBe(0);
  });

  it("a meter that never hears anything (its audio context never starts) gives a flat shape, not a broken one", () => {
    // What an analyser on a suspended context hands back, reading after reading: the midpoint, which is silence.
    const silent = new Uint8Array(512).fill(128);
    const readings = Array.from({ length: 200 }, () => levelOf(silent));
    expect(readings.every((level) => level === 0)).toBe(true);

    // The note still gets a shape that passes the check on the way in, and it draws as a level line.
    const waveform = encodeWaveform(readings);
    expect(waveform).toBeDefined();
    expect(validateWaveform(waveform)).toBe(waveform);
    const bars = waveformBars(waveform, 40);
    expect(bars).toHaveLength(40);
    expect(new Set(bars)).toEqual(new Set([0]));
    expect(bars.every((bar) => Number.isFinite(bar))).toBe(true);

    // No meter at all (the browser has no Web Audio): no shape is sent, and the note draws as the flat line.
    expect(encodeWaveform([])).toBeUndefined();
    expect(new Set(waveformBars(undefined, 40))).toEqual(new Set([0.18]));
  });

  it("travels with a voice note inside the encrypted payload, and only with a voice note", () => {
    const ref: AttachmentRef = {
      kind: "voice",
      id: `att_${"ab".repeat(16)}`,
      key: Buffer.alloc(32, 7).toString("base64"),
      digest: Buffer.alloc(32, 9).toString("base64"),
      mime: "audio/webm",
      size: 30_000,
      durationMs: 12_000,
      waveform: Buffer.from([1, 2, 3, 250]).toString("base64"),
    };
    const payload: TextPayload = {
      v: 1,
      kind: "text",
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sentAt: "2026-12-23T00:00:00.000Z",
      body: "🎤 Voice message (0:12)",
      attachment: ref,
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
    // A bad one is dropped and the note kept.
    const dropped = validateAttachmentRef({ ...ref, waveform: "!!!" });
    expect(dropped.waveform).toBeUndefined();
    expect(dropped.durationMs).toBe(12_000);
    expect(validateAttachmentRef({ ...ref, kind: "file", mime: "audio/webm" }).waveform).toBeUndefined();
  });
});

/** An audio element, as far as the player uses one. */
class FakeAudio implements AudioLike {
  src = "";
  currentTime = 0;
  duration = Number.NaN;
  playbackRate = 1;
  preservesPitch = false;
  paused = true;
  plays: string[] = [];
  failPlay = false;
  failWith: Error | null = null;
  private readonly listeners = new Map<string, (() => void)[]>();

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  async play(): Promise<void> {
    if (this.failPlay) throw this.failWith ?? new Error("NotAllowedError");
    this.paused = false;
    this.plays.push(this.src);
    this.emit("play");
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.emit("pause");
  }
  /** Play on by `seconds`. */
  advance(seconds: number): void {
    this.currentTime += seconds;
    this.emit("timeupdate");
  }
  finish(): void {
    this.paused = true;
    this.emit("pause");
    this.emit("ended");
  }
}

function setup(order: string[] = ["a", "b", "c"]) {
  const audio = new FakeAudio();
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const playback = new VoicePlayback({
    audio,
    storage,
    nextOf: (id) => order[order.indexOf(id) + 1] ?? null,
  });
  const loads: string[] = [];
  const note = (id: string, durationMs = 10_000): VoiceNote => ({
    id,
    durationMs,
    load: async () => {
      loads.push(id);
      return `blob:${id}`;
    },
  });
  for (const id of order) playback.register(note(id));
  return { audio, playback, loads, kept, note, storage };
}

describe("MD-4 playing voice notes", () => {
  it("fetches a note when it is first played, plays, pauses, and resumes without fetching again", async () => {
    const { audio, playback, loads } = setup();
    expect(playback.getState()).toMatchObject({ currentId: null, status: "idle", rate: 1 });
    expect(loads).toEqual([]);

    await playback.toggle("a");
    expect(loads).toEqual(["a"]);
    expect(audio.src).toBe("blob:a");
    expect(playback.getState()).toMatchObject({ currentId: "a", status: "playing" });

    audio.advance(4);
    expect(noteProgress(playback.getState(), "a", 10_000)).toEqual({ active: true, fraction: 0.4, remainingMs: 6000, status: "playing" });
    // Another note's bubble shows its whole length.
    expect(noteProgress(playback.getState(), "b", 7000)).toEqual({ active: false, fraction: 0, remainingMs: 7000, status: "idle" });

    await playback.toggle("a");
    expect(playback.getState().status).toBe("paused");
    await playback.toggle("a");
    expect(playback.getState()).toMatchObject({ status: "playing", positionMs: 4000 });
    expect(loads).toEqual(["a"]);
  });

  it("plays one note at a time: starting another stops the first", async () => {
    const { audio, playback } = setup();
    await playback.toggle("a");
    audio.advance(3);
    await playback.toggle("b");
    expect(audio.src).toBe("blob:b");
    expect(playback.getState()).toMatchObject({ currentId: "b", status: "playing" });
    expect(noteProgress(playback.getState(), "a", 10_000).active).toBe(false);
  });

  it("goes on with the next note in the chat when one ends, and stops after the last", async () => {
    const { audio, playback, loads } = setup(["a", "b"]);
    await playback.toggle("a");
    audio.advance(10);
    audio.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toEqual(["a", "b"]);
    expect(playback.getState()).toMatchObject({ currentId: "b", status: "playing" });
    audio.finish();
    await Promise.resolve();
    expect(playback.getState()).toMatchObject({ currentId: null, status: "idle", positionMs: 0 });
    expect(audio.plays).toEqual(["blob:a", "blob:b"]);
  });

  it("does not go on to a note that is no longer on screen", async () => {
    const { audio, playback } = setup(["a", "b"]);
    const off = playback.register({ id: "b", durationMs: 1, load: async () => "blob:b2" });
    off();
    await playback.toggle("a");
    audio.finish();
    await Promise.resolve();
    expect(playback.getState().status).toBe("idle");
  });

  it("plays at 1x, 1.5x and 2x, keeps the speed for the next note, and remembers it", async () => {
    const { audio, playback, kept, storage } = setup();
    expect(RATES).toEqual([1, 1.5, 2]);
    expect([1, 1.5, 2].map((rate) => nextRate(rate as 1))).toEqual([1.5, 2, 1]);
    await playback.toggle("a");
    expect(audio.playbackRate).toBe(1);
    expect(playback.cycleRate()).toBe(1.5);
    expect(audio.playbackRate).toBe(1.5);
    expect(playback.cycleRate()).toBe(2);
    expect(audio.playbackRate).toBe(2);
    expect(kept.get("up.voice.rate")).toBe("2");

    // The element forgets its speed with a new source in some engines; the player sets it again.
    audio.playbackRate = 1;
    await playback.toggle("b");
    expect(audio.playbackRate).toBe(2);
    expect(audio.preservesPitch).toBe(true);

    // Next visit: the same speed. Nonsense in storage is 1x.
    expect(new VoicePlayback({ audio: new FakeAudio(), storage }).getState().rate).toBe(2);
    kept.set("up.voice.rate", "7");
    expect(new VoicePlayback({ audio: new FakeAudio(), storage }).getState().rate).toBe(1);
    expect(playback.cycleRate()).toBe(1);
  });

  it("seeks within the playing note, and starts a resting note from where its bars were pressed", async () => {
    const { audio, playback } = setup();
    await playback.toggle("a");
    await playback.seek("a", 0.5);
    expect(audio.currentTime).toBe(5);
    expect(playback.getState().positionMs).toBe(5000);
    await playback.seek("b", 0.25);
    expect(audio.src).toBe("blob:b");
    expect(audio.currentTime).toBe(2.5);
    expect(playback.getState()).toMatchObject({ currentId: "b", status: "playing" });
    // The element's own length, once known, is the truth.
    audio.duration = 20;
    audio.emit("durationchange");
    await playback.seek("b", 0.5);
    expect(audio.currentTime).toBe(10);
    expect(noteProgress(playback.getState(), "b", 10_000)).toMatchObject({ fraction: 0.5, remainingMs: 10_000 });
  });

  it("says so when a note cannot be fetched or played, and a later press tries again", async () => {
    const { audio, playback } = setup();
    let fail = true;
    playback.register({
      id: "x",
      durationMs: 1000,
      load: async () => {
        if (fail) throw new Error("gone");
        return "blob:x";
      },
    });
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ currentId: "x", status: "error" });
    fail = false;
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ currentId: "x", status: "playing" });

    audio.failPlay = true;
    await playback.toggle("a");
    expect(playback.getState()).toMatchObject({ currentId: "a", status: "error" });
  });

  it("says why: the file is gone, it could not be fetched, or this device cannot play its format", async () => {
    const { audio, playback } = setup();
    let failure: unknown = new AttachmentGone();
    playback.register({
      id: "x",
      durationMs: 1000,
      load: async () => {
        if (failure) throw failure;
        return "blob:x";
      },
    });
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ status: "error", problem: "gone" });
    failure = new Error("network");
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ status: "error", problem: "fetch" });

    // Fetched and opened, and the player refuses it: the other device recorded a format this one has no player for.
    failure = null;
    audio.failPlay = true;
    audio.failWith = Object.assign(new Error("no supported source"), { name: "NotSupportedError" });
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ currentId: "x", status: "error", problem: "format" });
    // The same when the element reports it only after starting.
    audio.failPlay = false;
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ status: "playing", problem: null });
    audio.emit("error");
    expect(playback.getState()).toMatchObject({ status: "error", problem: "format" });

    // A press that was interrupted is not the format's fault.
    audio.failPlay = true;
    audio.failWith = Object.assign(new Error("interrupted"), { name: "AbortError" });
    await playback.toggle("x");
    expect(playback.getState()).toMatchObject({ status: "error", problem: "fetch" });

    expect(voiceFileName("audio/mp4")).toBe("voice-note.m4a");
    expect(voiceFileName("audio/webm;codecs=opus")).toBe("voice-note.webm");
    expect(voiceFileName("audio/ogg; codecs=opus")).toBe("voice-note.ogg");
  });

  it("a slow fetch does not start over a note pressed after it", async () => {
    const { audio, playback } = setup();
    let release!: (url: string) => void;
    playback.register({ id: "slow", durationMs: 1000, load: () => new Promise<string>((resolve) => (release = resolve)) });
    const first = playback.toggle("slow");
    expect(playback.getState()).toMatchObject({ currentId: "slow", status: "loading" });
    await playback.toggle("a");
    release("blob:slow");
    await first;
    expect(audio.src).toBe("blob:a");
    expect(playback.getState()).toMatchObject({ currentId: "a", status: "playing" });
  });

  it("stops when the playing note leaves the screen, and tells its listeners of every change", async () => {
    const { audio, playback } = setup([]);
    const seen: string[] = [];
    playback.subscribe(() => seen.push(playback.getState().status));
    const off = playback.register({ id: "n", durationMs: 1000, load: async () => "blob:n" });
    await playback.toggle("n");
    off();
    expect(audio.paused).toBe(true);
    expect(playback.getState()).toMatchObject({ currentId: null, status: "idle" });
    expect(seen).toEqual(expect.arrayContaining(["loading", "playing", "idle"]));
  });
});
