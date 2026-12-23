/**
 * The sounds of a call that is not connected yet (up-calls CL-2): the
 * ringtone of an incoming call and the ring-back a caller hears. Made with
 * the Web Audio API, so there is no sound file to ship or to load.
 *
 * A browser may refuse to start sound on a page the person has not touched
 * (an incoming call in a tab left open): then the call rings without sound,
 * the screen still shows it, and nothing here throws.
 */

export type CallTone = "ring" | "ringback";

/** Each tone as bursts: two frequencies together, on for `on` ms, then silent, repeating every `every` ms. */
const PATTERNS: Record<CallTone, { tones: [number, number]; bursts: { at: number; on: number }[]; every: number; gain: number }> = {
  // Two short bursts, then a pause: unmistakably "someone is calling".
  ring: { tones: [660, 880], bursts: [{ at: 0, on: 350 }, { at: 500, on: 350 }], every: 2_500, gain: 0.18 },
  // One long, quiet tone every few seconds: "it is ringing over there".
  ringback: { tones: [425, 450], bursts: [{ at: 0, on: 1_000 }], every: 4_000, gain: 0.06 },
};

export interface TonePlayer {
  play(tone: CallTone): void;
  stop(): void;
}

type AudioContextCtor = new () => AudioContext;

export function tonePlayer(scope: { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor } = globalThis as never): TonePlayer {
  let context: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let playing: CallTone | null = null;

  const burst = (ctx: AudioContext, tone: CallTone) => {
    const pattern = PATTERNS[tone];
    for (const { at, on } of pattern.bursts) {
      const start = ctx.currentTime + at / 1000;
      const end = start + on / 1000;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(pattern.gain, start + 0.02);
      gain.gain.setValueAtTime(pattern.gain, end - 0.04);
      gain.gain.linearRampToValueAtTime(0, end);
      gain.connect(ctx.destination);
      for (const frequency of pattern.tones) {
        const oscillator = ctx.createOscillator();
        oscillator.frequency.value = frequency;
        oscillator.connect(gain);
        oscillator.start(start);
        oscillator.stop(end + 0.01);
      }
    }
  };

  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    playing = null;
    const closing = context;
    context = null;
    void closing?.close().catch(() => undefined);
  };

  return {
    play(tone) {
      if (playing === tone) return;
      stop();
      const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
      if (!Ctor) return;
      try {
        const ctx = new Ctor();
        context = ctx;
        playing = tone;
        void ctx.resume().catch(() => undefined);
        burst(ctx, tone);
        timer = setInterval(() => {
          if (ctx.state === "running") burst(ctx, tone);
        }, PATTERNS[tone].every);
      } catch {
        stop();
      }
    },
    stop,
  };
}
