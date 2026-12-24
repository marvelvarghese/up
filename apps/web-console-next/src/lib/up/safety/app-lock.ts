/**
 * App lock (up-safety SF-3): Up asks for a face, a fingerprint or a passcode
 * before it shows anything.
 *
 * What it is: a lock on the open app, against someone holding the unlocked
 * device. What it is not: encryption. The stored data is already sealed
 * (the crypto store, the message store); the lock adds no key, and a passcode
 * here protects the screen, not the disk.
 *
 * - Native apps: the system's own prompt (Face ID, Touch ID, fingerprint,
 *   falling back to the device's passcode) through the `UpLock` plugin
 *   (lock-plugin.ts). Up never sees what was presented, only yes or no.
 * - Web: a passcode of six digits or more. Kept as a PBKDF2 verifier with its
 *   own salt, in this browser's local storage; wrong tries make the next one
 *   wait, doubling up to five minutes.
 *
 * Everything here is per device and never leaves it. This file is the rules
 * (no DOM); the screens are components/up/safety/app-lock.tsx.
 */
import { t } from "../../i18n";

export const LOCK_DELAYS = [0, 1, 5, 30] as const;
export type LockDelay = (typeof LOCK_DELAYS)[number];

export function lockDelayLabel(minutes: LockDelay): string {
  return minutes === 0 ? t("appLock.atOnce") : t("appLock.afterMinutes", { minutes });
}

/** A passcode as it is kept: never the passcode. */
export interface PasscodeVerifier {
  /** base64, 16 random bytes. */
  salt: string;
  /** base64, PBKDF2-SHA-256 of the passcode. */
  hash: string;
  iterations: number;
}

export interface LockSettings {
  enabled: boolean;
  delayMinutes: LockDelay;
  /** Web only: present whenever the lock is on. */
  verifier?: PasscodeVerifier;
}

export const LOCK_OFF: LockSettings = { enabled: false, delayMinutes: 0 };

export const PASSCODE_MIN_DIGITS = 6;
export const PASSCODE_MAX_DIGITS = 32;
export const PBKDF2_ITERATIONS = 310_000;

/** Why a passcode cannot be used, or null if it can. */
export function passcodeProblem(passcode: string): string | null {
  if (!/^\d*$/.test(passcode)) return t("appLock.useDigitsOnly");
  if (passcode.length < PASSCODE_MIN_DIGITS) return t("appLock.useAtLeastDigits", { min: PASSCODE_MIN_DIGITS });
  if (passcode.length > PASSCODE_MAX_DIGITS) return t("appLock.useAtMostDigits", { max: PASSCODE_MAX_DIGITS });
  if (/^(\d)\1+$/.test(passcode)) return t("appLock.doNotUseOneDigitRepeated");
  if ("01234567890123456789".includes(passcode) || "98765432109876543210".includes(passcode)) return t("appLock.doNotUseDigitsInA");
  return null;
}

const b64 = (bytes: Uint8Array): string => {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out);
};

const unb64 = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

async function derive(passcode: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256));
}

export async function makeVerifier(passcode: string, iterations: number = PBKDF2_ITERATIONS): Promise<PasscodeVerifier> {
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  return { salt: b64(salt), hash: b64(await derive(passcode, salt, iterations)), iterations };
}

export async function checkPasscode(passcode: string, verifier: PasscodeVerifier): Promise<boolean> {
  let expected: Uint8Array;
  let got: Uint8Array;
  try {
    expected = unb64(verifier.hash);
    got = await derive(passcode, unb64(verifier.salt), verifier.iterations);
  } catch {
    return false;
  }
  if (expected.length !== got.length) return false;
  // Every byte is compared, whatever the first difference.
  let diff = 0;
  for (let i = 0; i < got.length; i += 1) diff |= got[i]! ^ expected[i]!;
  return diff === 0;
}

// -- wrong tries -----------------------------------------------------------------

export interface TryState {
  /** Wrong tries in a row. */
  failed: number;
  /** Epoch ms before which no try is taken. */
  waitUntil: number;
}

export const NO_TRIES: TryState = { failed: 0, waitUntil: 0 };
/** Tries before the first wait. */
export const FREE_TRIES = 5;
export const MAX_WAIT_MS = 5 * 60_000;

/** After a wrong try: from the fifth on, the next try waits 30 s, then double, up to five minutes. */
export function afterWrongTry(state: TryState, now: number): TryState {
  const failed = state.failed + 1;
  if (failed < FREE_TRIES) return { failed, waitUntil: 0 };
  const wait = Math.min(MAX_WAIT_MS, 30_000 * 2 ** (failed - FREE_TRIES));
  return { failed, waitUntil: now + wait };
}

export function waitLeftMs(state: TryState, now: number): number {
  return Math.max(0, state.waitUntil - now);
}

// -- when it locks ---------------------------------------------------------------

/**
 * Whether Up should be locked now, given when it was last left (`awaySince`,
 * epoch ms, written each time the app is hidden; null if it never was or the
 * note is gone).
 *
 * - "At once": locked whenever it has been away at all, and at every start.
 * - After N minutes: locked once it has been away that long. A start with no
 *   note of when it was left (a first open, cleared storage, a crash) is
 *   locked: not knowing is not "just now".
 * - A clock that went backwards reads as away for long enough.
 */
export function shouldLock(settings: LockSettings, awaySince: number | null, now: number): boolean {
  if (!settings.enabled) return false;
  if (awaySince === null) return true;
  if (settings.delayMinutes === 0) return true;
  const away = now - awaySince;
  return away < 0 || away >= settings.delayMinutes * 60_000;
}

// -- keeping it ------------------------------------------------------------------

export interface LockStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const lockSettingsKey = (userId: string) => `up:lock:${userId}`;
export const lockAwayKey = (userId: string) => `up:lock-away:${userId}`;
export const lockTriesKey = (userId: string) => `up:lock-tries:${userId}`;
export const lockHeldKey = (userId: string) => `up:lock-held:${userId}`;

function isVerifier(value: unknown): value is PasscodeVerifier {
  const v = value as Partial<PasscodeVerifier> | null;
  return Boolean(v) && typeof v!.salt === "string" && typeof v!.hash === "string" && typeof v!.iterations === "number" && v!.iterations >= 1;
}

export function readLockSettings(storage: LockStorage, userId: string): LockSettings {
  try {
    const raw = storage.getItem(lockSettingsKey(userId));
    if (!raw) return LOCK_OFF;
    const parsed = JSON.parse(raw) as Partial<LockSettings>;
    const delayMinutes = (LOCK_DELAYS as readonly number[]).includes(parsed.delayMinutes as number) ? (parsed.delayMinutes as LockDelay) : 0;
    return { enabled: parsed.enabled === true, delayMinutes, ...(isVerifier(parsed.verifier) ? { verifier: parsed.verifier } : {}) };
  } catch {
    // Unreadable settings are not "off" if something was there: but there is nothing to check a passcode against, so off it is.
    return LOCK_OFF;
  }
}

export function writeLockSettings(storage: LockStorage, userId: string, settings: LockSettings): void {
  try {
    if (!settings.enabled) {
      storage.removeItem(lockSettingsKey(userId));
      storage.removeItem(lockAwayKey(userId));
      storage.removeItem(lockTriesKey(userId));
      storage.removeItem(lockHeldKey(userId));
      return;
    }
    storage.setItem(lockSettingsKey(userId), JSON.stringify(settings));
  } catch {
    // Storage refused: the lock stays as it was.
  }
}

export function readAwaySince(storage: LockStorage, userId: string): number | null {
  try {
    const raw = storage.getItem(lockAwayKey(userId));
    const at = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** Notes when Up was left. Only while the lock is on: nothing is written for a lock that is off, or after a wipe. */
export function noteAway(storage: LockStorage, userId: string, now: number): void {
  try {
    if (storage.getItem(lockSettingsKey(userId)) === null) return;
    storage.setItem(lockAwayKey(userId), String(now));
  } catch {
    // Nothing to do: the next start then locks, which is the safe side.
  }
}

/**
 * Whether Up is locked right now, kept so that a locked screen stays locked
 * across a reload or a restart whatever the delay is: reloading a locked page
 * must never be a way past it.
 */
export function readHeld(storage: LockStorage, userId: string): boolean {
  try {
    return storage.getItem(lockHeldKey(userId)) !== null;
  } catch {
    return false;
  }
}

export function writeHeld(storage: LockStorage, userId: string, held: boolean): void {
  try {
    if (held && storage.getItem(lockSettingsKey(userId)) !== null) storage.setItem(lockHeldKey(userId), "1");
    else storage.removeItem(lockHeldKey(userId));
  } catch {
    // ignore: a start with no note of when it was left locks anyway
  }
}

export function readTries(storage: LockStorage, userId: string): TryState {
  try {
    const parsed = JSON.parse(storage.getItem(lockTriesKey(userId)) ?? "null") as Partial<TryState> | null;
    if (parsed && typeof parsed.failed === "number" && typeof parsed.waitUntil === "number") return { failed: parsed.failed, waitUntil: parsed.waitUntil };
  } catch {
    // fall through
  }
  return NO_TRIES;
}

export function writeTries(storage: LockStorage, userId: string, state: TryState): void {
  try {
    if (state.failed === 0) storage.removeItem(lockTriesKey(userId));
    else storage.setItem(lockTriesKey(userId), JSON.stringify(state));
  } catch {
    // ignore
  }
}
