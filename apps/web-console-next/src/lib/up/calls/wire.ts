/**
 * What a call's set-up sends (up-calls CL-1; design:
 * specs/epics/up-calls/design.md §2). Every signal travels INSIDE the
 * ciphertext like any other payload (../wire.ts), encrypted per device with
 * the Signal Protocol, so the server that carries the ringing never sees a
 * session description, a certificate fingerprint or a network candidate.
 *
 *   { v: 1, kind: "call", id, conversationId, sentAt, callId, signal }
 *
 *   signal:
 *     { type: "offer",  media, sdp, fingerprint }                stored
 *     { type: "answer", sdp, fingerprint, offerFingerprint, video? }  stored
 *     { type: "hangup", reason, device? }                        stored
 *     { type: "ringing" }                                        ephemeral
 *     { type: "candidates", candidates: [...] }                  ephemeral
 *     { type: "media", video }                                   ephemeral (CL-3: a camera turned on or off)
 *
 * "Stored" signals wait in a device's Mailbox like a message (an offer must
 * ring a device that connects a few seconds later; a hang-up must reach a
 * device that was away, so it can say "missed call"). "Ephemeral" ones are
 * offered to open sockets and never stored: they are worthless a second later.
 *
 * `fingerprint` is the SHA-256 fingerprint of the certificate the sender's
 * media connection will present (DTLS). Because it arrives inside the Signal
 * session, it is as authentic as a message from that device; the receiver
 * holds the media connection to it (./fingerprint.ts, ./call-manager.ts).
 *
 * A client that does not know the kind acks and ignores it; a signal `type`
 * this client does not know reads as an unknown kind, the same way.
 *
 * This file imports only types from ../wire.ts, which calls `decodeCall`.
 */
import type { TextPayload } from "../wire";
import { isFingerprint } from "./fingerprint";

type Base = Pick<TextPayload, "v" | "id" | "conversationId" | "sentAt">;

export type CallMedia = "audio" | "video";

/**
 * Why a call was hung up, as the side that hung up says it:
 *   ended      someone pressed hang-up on a call that had been answered
 *   cancelled  the caller gave up before an answer
 *   timeout    nobody answered within the ring time (sent by the caller)
 *   declined   the person called pressed decline
 *   busy       the person called is in another call
 *   failed     the media could not connect, or a check failed
 *   glare      both called each other at once; this call gave way to the other
 */
export type HangupReason = "ended" | "cancelled" | "timeout" | "declined" | "busy" | "failed" | "glare";

const HANGUP_REASONS: ReadonlySet<string> = new Set<HangupReason>(["ended", "cancelled", "timeout", "declined", "busy", "failed", "glare"]);

/** One ICE candidate, as `RTCIceCandidate.toJSON()` gives it. */
export interface CallCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export type CallSignal =
  | { type: "offer"; media: CallMedia; sdp: string; fingerprint: string }
  /** `offerFingerprint` repeats the fingerprint of the offer being answered, so an answer cannot be moved to another call. */
  | { type: "answer"; sdp: string; fingerprint: string; offerFingerprint: string; video?: boolean }
  /** `device`: only that device (its libsignal number) of the receiving member is meant; everyone else ignores it. */
  | { type: "hangup"; reason: HangupReason; device?: number }
  | { type: "ringing" }
  | { type: "candidates"; candidates: CallCandidate[] }
  /** The sender's camera is now on, or off (CL-3). The picture itself needs no new negotiation (design §2.1). */
  | { type: "media"; video: boolean };

export interface CallPayload extends Base {
  kind: "call";
  /** The call: 32 lowercase hex characters, made by the caller. */
  callId: string;
  signal: CallSignal;
}

/** A session description, in UTF-16 code units. Real ones are 2 to 8 thousand. */
export const MAX_SDP_LENGTH = 20_000;
export const MAX_CANDIDATES_PER_SIGNAL = 32;
export const MAX_CANDIDATE_LENGTH = 1_024;

const ID = /^[0-9a-f]{32}$/;

/** Signals that wait in a Mailbox; the rest are offered to open sockets only. */
export function isStoredSignal(signal: CallSignal): boolean {
  return signal.type === "offer" || signal.type === "answer" || signal.type === "hangup";
}

function readSdp(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SDP_LENGTH && value.startsWith("v=0") ? value : null;
}

function readCandidate(raw: unknown): CallCandidate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.candidate !== "string" || c.candidate.length > MAX_CANDIDATE_LENGTH) return null;
  const out: CallCandidate = { candidate: c.candidate };
  if (c.sdpMid !== undefined && c.sdpMid !== null) {
    if (typeof c.sdpMid !== "string" || c.sdpMid.length > 64) return null;
    out.sdpMid = c.sdpMid;
  }
  if (c.sdpMLineIndex !== undefined && c.sdpMLineIndex !== null) {
    if (typeof c.sdpMLineIndex !== "number" || !Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 255) return null;
    out.sdpMLineIndex = c.sdpMLineIndex;
  }
  return out;
}

/**
 * Read a `call` payload from a decoded envelope. Returns null for a signal
 * type this client does not know (a newer client's: it then reads as an
 * unknown kind and is ignored); calls `fail` (which throws ../wire.ts's
 * `WireError`) for a known one that is malformed.
 */
export function decodeCall(r: Record<string, unknown>, base: Base, fail: (message: string) => never): CallPayload | null {
  if (typeof r.callId !== "string" || !ID.test(r.callId)) fail("bad call id");
  const callId = r.callId as string;
  if (!r.signal || typeof r.signal !== "object" || Array.isArray(r.signal)) fail("bad call signal");
  const s = r.signal as Record<string, unknown>;
  const done = (signal: CallSignal): CallPayload => ({ ...base, kind: "call", callId, signal });
  switch (s.type) {
    case "offer": {
      if (s.media !== "audio" && s.media !== "video") fail("bad call media");
      const sdp = readSdp(s.sdp);
      if (!sdp) fail("bad call offer");
      if (!isFingerprint(s.fingerprint)) fail("bad call fingerprint");
      return done({ type: "offer", media: s.media as CallMedia, sdp: sdp as string, fingerprint: s.fingerprint as string });
    }
    case "answer": {
      const sdp = readSdp(s.sdp);
      if (!sdp) fail("bad call answer");
      if (!isFingerprint(s.fingerprint) || !isFingerprint(s.offerFingerprint)) fail("bad call fingerprint");
      if (s.video !== undefined && typeof s.video !== "boolean") fail("bad call answer video");
      return done({
        type: "answer",
        sdp: sdp as string,
        fingerprint: s.fingerprint as string,
        offerFingerprint: s.offerFingerprint as string,
        ...(typeof s.video === "boolean" ? { video: s.video } : {}),
      });
    }
    case "hangup": {
      if (typeof s.reason !== "string") fail("bad hangup reason");
      // A reason a newer client added still ends the call.
      const reason = (HANGUP_REASONS.has(s.reason as string) ? s.reason : "ended") as HangupReason;
      if (s.device === undefined || s.device === null) return done({ type: "hangup", reason });
      if (typeof s.device !== "number" || !Number.isInteger(s.device) || s.device < 1 || s.device > 127) fail("bad hangup device");
      return done({ type: "hangup", reason, device: s.device as number });
    }
    case "ringing":
      return done({ type: "ringing" });
    case "candidates": {
      if (!Array.isArray(s.candidates) || s.candidates.length === 0 || s.candidates.length > MAX_CANDIDATES_PER_SIGNAL) fail("bad call candidates");
      const candidates = (s.candidates as unknown[]).map(readCandidate);
      if (candidates.some((candidate) => candidate === null)) fail("bad call candidate");
      return done({ type: "candidates", candidates: candidates as CallCandidate[] });
    }
    case "media":
      if (typeof s.video !== "boolean") fail("bad call media signal");
      return done({ type: "media", video: s.video as boolean });
    default:
      return null;
  }
}
