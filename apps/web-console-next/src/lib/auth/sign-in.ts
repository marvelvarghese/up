/**
 * The sign-in screen's rules, kept apart from React so they can be tested on
 * their own: the six-digit code boxes, the resend countdown, the email check,
 * and when the test environment's code may be shown.
 */
import { t } from "../i18n";

/** Digits in a sign-in code. The identity worker issues six. */
export const CODE_LENGTH = 6;

/** Seconds before "Resend code" becomes available. */
export const RESEND_AFTER_SECONDS = 30;

/** One entry per box: "" or a single digit. */
export type CodeDigits = readonly string[];

export interface CodeEdit {
  digits: string[];
  /** The box that should hold focus after the edit. */
  focus: number;
}

export function emptyCode(): string[] {
  return Array.from({ length: CODE_LENGTH }, () => "");
}

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

export function codeOf(digits: CodeDigits): string {
  return digits.join("");
}

export function isComplete(digits: CodeDigits): boolean {
  return digits.length === CODE_LENGTH && digits.every((d) => /^\d$/.test(d));
}

const clampBox = (index: number): number => Math.max(0, Math.min(CODE_LENGTH - 1, index));

/**
 * What a box's input event does. `raw` is the box's new value, which can be:
 * one digit typed into an empty box; two characters when a digit is typed
 * into a box that already holds one; or a whole code, from paste or the
 * browser's one-time-code autofill. A whole code always fills from the first
 * box; anything shorter fills from this box onward. Focus moves to the box
 * after the last one written, and stays on the last box when the code is full.
 */
export function typeAt(digits: CodeDigits, index: number, raw: string): CodeEdit {
  const next = [...digits];
  let chars = digitsOnly(raw);
  const current = digits[index] ?? "";
  // Typing over a box that already holds a digit: keep only the new one.
  if (current && chars.length === 2 && raw.length === 2) {
    chars = chars[0] === current ? chars.slice(1) : chars.slice(0, 1);
  }
  if (chars.length === 0) {
    // Letters, or the box was cleared: nothing to write.
    if (raw === "") next[index] = "";
    return { digits: next, focus: index };
  }
  const start = chars.length >= CODE_LENGTH ? 0 : index;
  const written = chars.slice(0, CODE_LENGTH - start);
  for (let i = 0; i < written.length; i += 1) next[start + i] = written[i]!;
  return { digits: next, focus: clampBox(start + written.length) };
}

/** Paste anywhere in the group: the same as typing the pasted text into that box. */
export function pasteAt(digits: CodeDigits, index: number, text: string): CodeEdit {
  return typeAt(digits, index, digitsOnly(text));
}

/**
 * Backspace in a box: clear it, or, when it is already empty, clear the box
 * before it and move there, the way a single field would.
 */
export function backspaceAt(digits: CodeDigits, index: number): CodeEdit {
  const next = [...digits];
  if (next[index]) {
    next[index] = "";
    return { digits: next, focus: index };
  }
  const previous = clampBox(index - 1);
  next[previous] = "";
  return { digits: next, focus: previous };
}

/** Seconds left before resend, from when the code was sent. Never negative. */
export function secondsLeft(sentAtMs: number, nowMs: number, total = RESEND_AFTER_SECONDS): number {
  const elapsed = Math.floor((nowMs - sentAtMs) / 1000);
  return Math.max(0, total - Math.max(0, elapsed));
}

/** "0:27": the countdown as a clock. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The inline message for an email field, or null when it can be sent. */
export function emailProblem(value: string): string | null {
  const email = value.trim();
  if (email === "") return t("signIn.enterYourEmailAddress");
  // The server is the real judge; this catches typos before a round trip.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return t("signIn.thatDoesntLookLikeAnEmail");
  return null;
}

/**
 * The code the API hands back in its test mode ("local_debug" delivery), to
 * show on screen; null when there is none to show. Prod never shows one, even
 * if a misconfigured server sent it.
 */
export function visibleDebugCode(code: string | null | undefined, environment: string | undefined): string | null {
  if (!code) return null;
  if (environment === "prod" || environment === "production") return null;
  return code;
}

/** The display name to save, or the reason it can't be. */
export function nameProblem(value: string): string | null {
  const name = value.trim();
  if (name === "") return t("signIn.enterYourName");
  if (name.length > 64) return t("signIn.use64CharactersOrFewer");
  return null;
}
