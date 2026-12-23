/**
 * What a member chose about calls on this device (up-calls CL-2): whether
 * calls go through the relay only (design §5.6). Kept in localStorage beside
 * the other per-member preferences; it is not secret and is not synced.
 */

export function relayOnlyPrefKey(userId: string): string {
  return `up:prefs:calls-relay-only:${userId}`;
}

export function readRelayOnlyPref(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(relayOnlyPrefKey(userId)) === "on";
  } catch {
    return false;
  }
}

export function writeRelayOnlyPref(userId: string, on: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(relayOnlyPrefKey(userId), on ? "on" : "off");
  } catch {
    // Storage refused: the choice lasts until the page is closed.
  }
}
