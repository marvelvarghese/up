/**
 * A voice note's shape (up-media MD-4): how loud it was, as at most 64 bars,
 * one byte each, carried in the encrypted message as base64. Pure.
 */

import { fromBase64, toBase64 } from "../base64";

export const WAVEFORM_BARS = 64;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A well-formed waveform (base64 of 1 to 64 bytes), or undefined. */
export function validateWaveform(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(WAVEFORM_BARS / 3) * 4 || value.length % 4 !== 0 || !BASE64.test(value)) {
    return undefined;
  }
  try {
    const bytes = fromBase64(value);
    return bytes.length >= 1 && bytes.length <= WAVEFORM_BARS ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Loudness samples (each 0..1, any number of them) as at most `bars` bars:
 * the loudest sample of each stretch, scaled so the loudest bar is full
 * height. A recording quieter than `floor` everywhere stays low rather than
 * being blown up into noise.
 */
export function reduceWaveform(samples: readonly number[], bars = WAVEFORM_BARS, floor = 0.02): Uint8Array {
  const count = Math.min(bars, samples.length);
  const out = new Uint8Array(count);
  if (count === 0) return out;
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * samples.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * samples.length) / count));
    let peak = 0;
    for (let j = from; j < to; j++) peak = Math.max(peak, Math.min(1, Math.max(0, samples[j] ?? 0)));
    peaks.push(peak);
  }
  const loudest = Math.max(floor, ...peaks);
  for (let i = 0; i < count; i++) out[i] = Math.round((peaks[i]! / loudest) * 255);
  return out;
}

export function encodeWaveform(samples: readonly number[]): string | undefined {
  const bars = reduceWaveform(samples);
  return bars.length > 0 ? toBase64(bars) : undefined;
}

/**
 * The heights to draw, each 0..1, exactly `bars` of them: the note's own
 * shape stretched or squeezed to fit, or a flat line for a note that came
 * without one (from a client older than MD-4).
 */
export function waveformBars(waveform: string | undefined, bars: number): number[] {
  const checked = validateWaveform(waveform);
  if (!checked) return Array.from({ length: bars }, () => 0.18);
  const bytes = fromBase64(checked);
  return Array.from({ length: bars }, (_, i) => {
    const from = Math.floor((i * bytes.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * bytes.length) / bars));
    let peak = 0;
    for (let j = from; j < to && j < bytes.length; j++) peak = Math.max(peak, bytes[j]!);
    return peak / 255;
  });
}

/** The loudness (0..1) of one buffer of 8-bit time-domain samples, as an analyser gives them (128 is silence). */
export function levelOf(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) {
    const v = (sample - 128) / 128;
    sum += v * v;
  }
  // Speech's RMS is small; lift it so ordinary talking fills most of the meter.
  return Math.min(1, Math.sqrt(sum / samples.length) * 3);
}
