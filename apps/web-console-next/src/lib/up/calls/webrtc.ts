/**
 * The media layer over the platform's own WebRTC (up-calls CL-2; design §4,
 * §5): `RTCPeerConnection`, `getUserMedia`, nothing else. No library and
 * nothing loaded from anywhere: the browser and the native apps' web views
 * bring all of it.
 *
 * WHAT A SESSION IS. One `RTCPeerConnection` with a certificate made for
 * this call alone (so a fingerprint links nothing across calls), the
 * microphone's track, and two media lines negotiated once: audio, and a
 * video line that carries nothing until a camera is turned on (CL-3), so
 * adding video never needs a second negotiation.
 *
 * NOTHING IS HEARD BEFORE `admit()`. Tracks that arrive from the other side
 * are collected with `enabled = false` and are attached to no element. Only
 * `admit()`, which the call manager calls after the fingerprint check, turns
 * them on and hands the stream to the sink that plays it.
 *
 * THE CERTIFICATE THE OTHER SIDE PRESENTED. `remoteFingerprint()` reads it
 * from the DTLS transport (`getRemoteCertificates`, hashed here) or, where
 * that is not there, from the connection's statistics. Where a platform
 * offers neither it answers null, and the manager records that the call
 * rests on the platform's own check against the description.
 */
import type { CallIceServer } from "@saas/contracts/messaging";
import { localFingerprint, normalizeFingerprint } from "./fingerprint";
import type { CallMediaLayer, CallMediaOptions, CallMediaSession, LocalDescription } from "./media";
import type { CallCandidate } from "./wire";

/** Where the other side's media goes once it may be heard: an `<audio>` element in the page (components/up/calls). */
export interface CallSink {
  attach(stream: MediaStream): void;
  detach(): void;
}

export interface WebRtcDeps {
  sink: CallSink;
  /** Default: the page's `RTCPeerConnection` and `navigator.mediaDevices`. */
  PeerConnection?: typeof RTCPeerConnection;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  setTimer?: (callback: () => void, ms: number) => unknown;
}

/** Candidates found within this long of each other go out as one signal. */
const CANDIDATE_BATCH_MS = 60;

/** True where this page can make a call at all. */
export function webRtcAvailable(scope: { RTCPeerConnection?: unknown; navigator?: { mediaDevices?: { getUserMedia?: unknown } } } = globalThis as never): boolean {
  return typeof scope.RTCPeerConnection === "function" && typeof scope.navigator?.mediaDevices?.getUserMedia === "function";
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

class WebRtcSession implements CallMediaSession {
  private readonly remote = new MediaStream();
  private admitted = false;
  private closed = false;
  private pending: CallCandidate[] = [];
  private batching = false;

  constructor(
    private readonly pc: RTCPeerConnection,
    private readonly local: MediaStream,
    private readonly options: CallMediaOptions,
    private readonly deps: WebRtcDeps,
  ) {
    pc.onicecandidate = (event) => {
      if (!event.candidate || this.closed) return;
      const { candidate, sdpMid, sdpMLineIndex } = event.candidate.toJSON();
      if (typeof candidate !== "string" || candidate.length === 0) return;
      this.pending.push({ candidate, sdpMid: sdpMid ?? null, sdpMLineIndex: sdpMLineIndex ?? null });
      if (this.batching) return;
      this.batching = true;
      (deps.setTimer ?? setTimeout)(() => {
        this.batching = false;
        const batch = this.pending.splice(0);
        if (batch.length && !this.closed) options.events.candidates(batch);
      }, CANDIDATE_BATCH_MS);
    };
    pc.onconnectionstatechange = () => {
      if (this.closed) return;
      const state = pc.connectionState;
      if (state === "connected" || state === "disconnected" || state === "failed") options.events.state(state);
    };
    pc.ontrack = (event) => {
      // Collected, silent and unattached until the manager admits the other side.
      event.track.enabled = this.admitted;
      if (!this.remote.getTracks().includes(event.track)) this.remote.addTrack(event.track);
    };
  }

  private describe(): LocalDescription {
    const sdp = this.pc.localDescription?.sdp ?? "";
    const fingerprint = localFingerprint(sdp);
    if (!fingerprint) throw new Error("the local description states no single SHA-256 fingerprint");
    return { sdp, fingerprint };
  }

  async createOffer(): Promise<LocalDescription> {
    for (const track of this.local.getAudioTracks()) this.pc.addTrack(track, this.local);
    // The video line of every call (design §2.1): negotiated now, empty until a camera is on.
    this.pc.addTransceiver("video", { direction: "sendrecv" });
    await this.pc.setLocalDescription(await this.pc.createOffer());
    return this.describe();
  }

  async acceptOffer(sdp: string): Promise<LocalDescription> {
    await this.pc.setRemoteDescription({ type: "offer", sdp });
    const audio = this.local.getAudioTracks()[0] ?? null;
    for (const transceiver of this.pc.getTransceivers()) {
      const kind = transceiver.receiver.track.kind;
      transceiver.direction = "sendrecv";
      if (kind === "audio" && audio) await transceiver.sender.replaceTrack(audio);
    }
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    return this.describe();
  }

  async acceptAnswer(sdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: "answer", sdp });
  }

  async addCandidates(batch: CallCandidate[]): Promise<void> {
    for (const candidate of batch) {
      if (this.closed) return;
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // One candidate the platform will not take does not end the call: the others may connect it.
      }
    }
  }

  async remoteFingerprint(): Promise<string | null> {
    const transports = new Set<RTCDtlsTransport>();
    for (const receiver of this.pc.getReceivers()) if (receiver.transport) transports.add(receiver.transport);
    for (const transport of transports) {
      const chain = typeof transport.getRemoteCertificates === "function" ? transport.getRemoteCertificates() : [];
      // The first certificate of the chain is the other side's own.
      if (chain[0]) return normalizeFingerprint("sha-256", hex(await crypto.subtle.digest("SHA-256", chain[0])));
    }
    try {
      const stats = await this.pc.getStats();
      type Report = { type?: string; remoteCertificateId?: string; fingerprint?: string; fingerprintAlgorithm?: string };
      const reports = new Map<string, Report>();
      let certificateId: string | undefined;
      stats.forEach((report: Report, id: string) => {
        reports.set(id, report);
        if (report.type === "transport" && report.remoteCertificateId) certificateId ??= report.remoteCertificateId;
      });
      const certificate = certificateId ? reports.get(certificateId) : undefined;
      if (certificate?.fingerprint && certificate.fingerprintAlgorithm) {
        return normalizeFingerprint(certificate.fingerprintAlgorithm, certificate.fingerprint);
      }
    } catch {
      // No statistics: fall through to "cannot say".
    }
    return null;
  }

  admit(): void {
    if (this.closed || this.admitted) return;
    this.admitted = true;
    for (const track of this.remote.getTracks()) track.enabled = true;
    this.deps.sink.attach(this.remote);
  }

  setMicrophone(on: boolean): void {
    for (const track of this.local.getAudioTracks()) track.enabled = on;
  }

  setIceServers(iceServers: CallIceServer[]): void {
    if (this.closed) return;
    try {
      this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers });
    } catch {
      // The connection keeps the servers it has; the call goes on while its path holds.
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.sink.detach();
    for (const track of this.local.getTracks()) track.stop();
    for (const track of this.remote.getTracks()) track.stop();
    this.pc.onicecandidate = null;
    this.pc.onconnectionstatechange = null;
    this.pc.ontrack = null;
    this.pc.close();
  }
}

export function webRtcMediaLayer(deps: WebRtcDeps): CallMediaLayer {
  return {
    async open(options: CallMediaOptions): Promise<CallMediaSession> {
      const PeerConnection = deps.PeerConnection ?? RTCPeerConnection;
      const getUserMedia = deps.getUserMedia ?? ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));
      // The microphone first: if the person says no, nothing else has been made.
      const local = await getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      try {
        const certificate = await PeerConnection.generateCertificate({ name: "ECDSA", namedCurve: "P-256" } as EcKeyGenParams);
        const pc = new PeerConnection({
          iceServers: options.iceServers,
          certificates: [certificate],
          bundlePolicy: "max-bundle",
          iceTransportPolicy: options.relayOnly ? "relay" : "all",
        });
        return new WebRtcSession(pc, local, options, deps);
      } catch (error) {
        for (const track of local.getTracks()) track.stop();
        throw error;
      }
    },
  };
}
