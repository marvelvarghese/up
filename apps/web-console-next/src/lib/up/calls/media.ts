/**
 * The media layer as the call manager sees it (up-calls design §3): one
 * session per call, which makes and takes session descriptions, gathers and
 * takes network candidates, and says when the two devices are connected.
 * The manager knows nothing of WebRTC; CL-2 implements this port over
 * `RTCPeerConnection`, and the tests implement it in memory.
 *
 * Two rules the port exists to hold:
 *
 *   - `admit()` is the only thing that lets the other side's sound or
 *     picture out. A session must not play anything it received before the
 *     manager calls it, and the manager calls it only after the fingerprint
 *     check has passed.
 *   - `remoteFingerprint()` is the certificate the other side actually
 *     presented in the handshake, not the one a description claimed.
 */
import type { CallIceServer } from "@saas/contracts/messaging";
import type { CallCandidate, CallMedia } from "./wire";

/** A local session description and the fingerprint of the certificate this side will present. */
export interface LocalDescription {
  sdp: string;
  fingerprint: string;
}

export type CallMediaState = "connected" | "disconnected" | "failed";

export interface CallMediaEvents {
  /** Network candidates gathered on this side, to send to the other. */
  candidates(batch: CallCandidate[]): void;
  state(state: CallMediaState): void;
}

export interface CallMediaSession {
  /** The caller's side: describe this device's end of the call. */
  createOffer(): Promise<LocalDescription>;
  /** The called side: take the caller's description and answer it. */
  acceptOffer(sdp: string): Promise<LocalDescription>;
  /** The caller's side: take the answer. */
  acceptAnswer(sdp: string): Promise<void>;
  addCandidates(batch: CallCandidate[]): Promise<void>;
  /**
   * `sha-256 AB:…` of the certificate the other side presented, once
   * connected. Null where the platform cannot say: the browser's own check
   * against the description (which came through the Signal session) is then
   * the only one.
   */
  remoteFingerprint(): Promise<string | null>;
  /** Let the other side be heard and seen. Called once, after verification. */
  admit(): void;
  /** Mute or unmute this side's microphone. The call goes on; silence is sent. */
  setMicrophone(on: boolean): void;
  /** Newer ICE servers for the connection as it runs: a relay credential renewed before the old one runs out. */
  setIceServers(iceServers: CallIceServer[]): void;
  /** Whether this side's camera is on and its picture is being sent. */
  camera(): boolean;
  /** Turn this side's camera on or off. Rejects when the camera cannot be used; the call goes on without it. */
  setCamera(on: boolean): Promise<void>;
  /** Use the other camera (front or back). Does nothing while the camera is off. */
  switchCamera(): Promise<void>;
  /** Stop everything and release the microphone and camera. Safe to call twice. */
  close(): void;
}

export interface CallMediaOptions {
  callId: string;
  /** "video": open the camera with the microphone. A camera that cannot be used leaves a voice call, not a failed one. */
  media: CallMedia;
  iceServers: CallIceServer[];
  /** Use the relay only, so the other side never learns this device's address (design §5.6). */
  relayOnly: boolean;
  events: CallMediaEvents;
}

export interface CallMediaLayer {
  /** Open a session: ask for the microphone (and camera), prepare the connection. Rejects when the person refuses. */
  open(options: CallMediaOptions): Promise<CallMediaSession>;
}
