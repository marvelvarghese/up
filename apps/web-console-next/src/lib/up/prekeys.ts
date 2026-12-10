/**
 * When a device uploads more prekeys, and how many. Pure rules; the device
 * session (device-session.ts) does the work.
 *
 * Every session someone starts with this device spends one EC one-time prekey
 * and one Kyber one-time prekey. When the server runs out it falls back to
 * the last-resort Kyber key and no one-time EC key, which still works but
 * gives up the one-time keys' protection, so the client keeps the pool full.
 */

import { MESSAGING_LIMITS, type PreKeyCounts } from "@saas/contracts/messaging";

/** A full pool, of each kind: what registration uploads and a top-up restores. */
export const ONE_TIME_PREKEY_TARGET = 100;
/** Top up when fewer than this many of either kind are left on the server. */
export const ONE_TIME_PREKEY_LOW = MESSAGING_LIMITS.lowOneTimePreKeyThreshold;
/** A signed prekey (and the Kyber last-resort key with it) is replaced at this age. */
export const SIGNED_PREKEY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface TopUpPlan {
  /** EC one-time prekeys to generate and upload. */
  oneTime: number;
  /** Kyber one-time prekeys to generate and upload. */
  kyberOneTime: number;
}

/**
 * How many keys to upload given what the server still holds. Nothing while
 * both kinds are at or above the low mark; once either falls below it, both
 * go back to the target in one upload (a session spends one of each, so the
 * other kind is about to cross the mark too).
 */
export function planTopUp(counts: PreKeyCounts): TopUpPlan {
  const low = counts.oneTime < ONE_TIME_PREKEY_LOW || counts.kyberOneTime < ONE_TIME_PREKEY_LOW;
  if (!low) return { oneTime: 0, kyberOneTime: 0 };
  return {
    oneTime: missing(counts.oneTime),
    kyberOneTime: missing(counts.kyberOneTime),
  };
}

function missing(have: number): number {
  const count = Number.isFinite(have) ? Math.max(0, Math.floor(have)) : 0;
  return Math.min(MESSAGING_LIMITS.maxKeysPerUpload, Math.max(0, ONE_TIME_PREKEY_TARGET - count));
}

/** True when the signed prekey made at `signedPreKeyAt` is due for rotation. */
export function signedPreKeyIsStale(signedPreKeyAt: number, now: number): boolean {
  return now - signedPreKeyAt > SIGNED_PREKEY_MAX_AGE_MS;
}
