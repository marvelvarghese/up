/**
 * The recipient hint (design §6): who a packet is for, without saying so.
 *
 *   hint = SHA-256("up-mesh/hint" ‖ 0 ‖ org ‖ 0 ‖ device ‖ 0 ‖ day)[0..16]
 *
 * `day` is the UTC day number, so a hint changes daily and a relaying member
 * cannot follow one device's traffic across days by its hint. A phone accepts
 * its hint for today and the days either side (clocks disagree near midnight).
 */

import { HINT_BYTES } from "./constants";
import { equal, utf8 } from "./bytes";

export function utcDay(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000);
}

export async function recipientHint(org: string, device: string, day: number): Promise<Uint8Array> {
  const input = utf8.encode(`up-mesh/hint\u0000${org}\u0000${device}\u0000${day}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return digest.slice(0, HINT_BYTES);
}

/** The hints this device answers to around `nowMs`: yesterday, today and tomorrow. */
export async function myHints(org: string, device: string, nowMs: number): Promise<Uint8Array[]> {
  const day = utcDay(nowMs);
  return Promise.all([day - 1, day, day + 1].map((d) => recipientHint(org, device, d)));
}

export function matchesAny(hint: Uint8Array, mine: Uint8Array[]): boolean {
  return mine.some((h) => equal(h, hint));
}
