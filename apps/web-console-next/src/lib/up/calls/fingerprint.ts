/**
 * The check that keeps a relay, or the server, out of the middle of a call
 * (up-calls design §4).
 *
 * WebRTC encrypts media with keys agreed in a DTLS handshake between the two
 * devices. What stops someone in between from doing a handshake with each
 * side is the certificate fingerprint: each side says, in its session
 * description, which certificate it will present, and the browser refuses a
 * connection whose certificate does not match. That only helps if the
 * description itself cannot be changed on the way, and in Up it cannot: it
 * travels inside the Signal session.
 *
 * So the rule here is small and strict. A description is accepted only if
 * every `a=fingerprint` line in it is the SHA-256 fingerprint the signal
 * states, and there is at least one. Anything else (no fingerprint, a second
 * different one, a weaker hash) is refused before the media layer sees it.
 * After the connection is up, the call manager asks the media layer for the
 * certificate the other side actually presented and compares again, where the
 * platform can tell.
 *
 * Pure text handling: no WebRTC types here.
 */

const FINGERPRINT = /^sha-256 (?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const LINE = /^a=fingerprint:(\S+)[ \t]+(\S+)[ \t]*$/gim;

/** `sha-256 AB:CD:…` (32 bytes, upper-case hex): the one form a signal may carry. */
export function isFingerprint(value: unknown): value is string {
  return typeof value === "string" && FINGERPRINT.test(value);
}

/** An algorithm and value as they appear in a description or in certificate statistics, in the form signals carry. */
export function normalizeFingerprint(algorithm: string, value: string): string {
  return `${algorithm.trim().toLowerCase()} ${value.trim().toUpperCase()}`;
}

/** Every fingerprint a session description states, normalized, in order. */
export function sdpFingerprints(sdp: string): string[] {
  const found: string[] = [];
  for (const match of sdp.matchAll(LINE)) found.push(normalizeFingerprint(match[1]!, match[2]!));
  return found;
}

/** The fingerprint a local description states, or null when it states none, more than one, or not SHA-256. */
export function localFingerprint(sdp: string): string | null {
  const unique = [...new Set(sdpFingerprints(sdp))];
  return unique.length === 1 && isFingerprint(unique[0]) ? unique[0]! : null;
}

/** True when the description presents exactly the stated certificate and no other. */
export function sdpMatchesFingerprint(sdp: string, fingerprint: string): boolean {
  if (!isFingerprint(fingerprint)) return false;
  const stated = sdpFingerprints(sdp);
  return stated.length > 0 && stated.every((one) => one === fingerprint);
}
