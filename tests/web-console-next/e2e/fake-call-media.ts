// A media layer with no media (up-calls CL-1): the port of
// apps/web-console-next/src/lib/up/calls/media.ts, played from the signals
// alone, so the calls' signalling can be exercised with no microphone, no
// network path and no WebRTC. The unit tests use it; the two sides share no
// memory, only what they send each other through the real messenger. (The
// browser tests use the real media layer with a fake microphone instead.)
//
// What stands in for what:
//   - a session description is a small, well-formed SDP with one
//     `a=fingerprint` line: the session's "certificate";
//   - a candidate carries, after the usual fields, `x-cert <fingerprint>`:
//     the certificate this side "presents in the handshake". An honest
//     session presents the one it described; `presentAs` makes it present
//     another, which is what someone in the middle would look like;
//   - the session is "connected" once it has the other side's description
//     and one of its candidates.
//
// Self-contained: no imports, nothing from outside the function.

export interface FakeCallSession {
  callId: string;
  media: string;
  iceServers: { urls: string[]; username?: string; credential?: string }[];
  /** This side's certificate fingerprint. */
  certificate: string;
  remoteSdp: string | null;
  /** The certificate the other side presented. */
  presented: string | null;
  candidatesTaken: number;
  /** `admit()` was called: the other side would be heard from here on. */
  admitted: boolean;
  connected: boolean;
  closed: boolean;
  /** The microphone is on (not muted). */
  microphone: boolean;
  /** The camera is on. */
  camera: boolean;
  /** How often the camera was switched to the other one. */
  cameraSwitches: number;
  relayOnly: boolean;
  /** Make the media drop or fail, as a lost network would. */
  lose(state: "disconnected" | "failed" | "connected"): void;
}

export interface FakeCallMedia {
  sessions: FakeCallSession[];
  /** The person refuses the microphone. */
  refuse: boolean;
  /** The camera cannot be used (refused, or there is none). */
  refuseCamera: boolean;
  /** Present this certificate in the handshake instead of the one described. */
  presentAs: string | null;
  /** The platform cannot show which certificate was presented. */
  blind: boolean;
  open(options: {
    callId: string;
    media: string;
    iceServers: { urls: string[]; username?: string; credential?: string }[];
    relayOnly?: boolean;
    events: { candidates(batch: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null }[]): void; state(state: "connected" | "disconnected" | "failed"): void };
  }): Promise<{
    createOffer(): Promise<{ sdp: string; fingerprint: string }>;
    acceptOffer(sdp: string): Promise<{ sdp: string; fingerprint: string }>;
    acceptAnswer(sdp: string): Promise<void>;
    addCandidates(batch: { candidate: string }[]): Promise<void>;
    remoteFingerprint(): Promise<string | null>;
    admit(): void;
    setMicrophone(on: boolean): void;
    setIceServers(iceServers: { urls: string[]; username?: string; credential?: string }[]): void;
    camera(): boolean;
    setCamera(on: boolean): Promise<void>;
    switchCamera(): Promise<void>;
    close(): void;
  }>;
}

export function fakeCallMedia(): FakeCallMedia {
  const newFingerprint = (): string => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return `sha-256 ${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":")}`;
  };
  const layer: FakeCallMedia = {
    sessions: [],
    refuse: false,
    refuseCamera: false,
    presentAs: null,
    blind: false,
    async open({ callId, media, iceServers, relayOnly, events }) {
      if (layer.refuse) throw new Error("NotAllowedError");
      const session: FakeCallSession = {
        callId,
        media,
        iceServers,
        certificate: newFingerprint(),
        remoteSdp: null,
        presented: null,
        candidatesTaken: 0,
        admitted: false,
        connected: false,
        closed: false,
        microphone: true,
        camera: media === "video" && !layer.refuseCamera,
        cameraSwitches: 0,
        relayOnly: Boolean(relayOnly),
        lose(state) {
          if (!session.closed) events.state(state);
        },
      };
      layer.sessions.push(session);
      const describe = (setup: string): string =>
        [
          "v=0",
          `o=- ${Date.now()} 2 IN IP4 127.0.0.1`,
          "s=-",
          "t=0 0",
          "m=audio 9 UDP/TLS/RTP/SAVPF 111",
          "c=IN IP4 0.0.0.0",
          "a=mid:0",
          `a=setup:${setup}`,
          `a=fingerprint:${session.certificate}`,
          ...(media === "video" ? ["m=video 9 UDP/TLS/RTP/SAVPF 96", "c=IN IP4 0.0.0.0", "a=mid:1", `a=setup:${setup}`, `a=fingerprint:${session.certificate}`] : []),
          "",
        ].join("\r\n");
      const gather = (): void => {
        setTimeout(() => {
          if (session.closed) return;
          const presented = layer.presentAs ?? session.certificate;
          events.candidates([
            { candidate: `candidate:1 1 udp 2122260223 192.0.2.10 50000 typ host x-cert ${presented}`, sdpMid: "0", sdpMLineIndex: 0 },
            { candidate: `candidate:2 1 udp 1686052607 198.51.100.7 50001 typ srflx raddr 192.0.2.10 rport 50000 x-cert ${presented}`, sdpMid: "0", sdpMLineIndex: 0 },
          ]);
        }, 0);
      };
      const maybeConnect = (): void => {
        if (session.closed || session.connected || !session.remoteSdp || !session.presented) return;
        session.connected = true;
        setTimeout(() => {
          if (!session.closed) events.state("connected");
        }, 0);
      };
      return {
        async createOffer() {
          gather();
          return { sdp: describe("actpass"), fingerprint: session.certificate };
        },
        async acceptOffer(sdp) {
          session.remoteSdp = sdp;
          gather();
          maybeConnect();
          return { sdp: describe("active"), fingerprint: session.certificate };
        },
        async acceptAnswer(sdp) {
          session.remoteSdp = sdp;
          maybeConnect();
        },
        async addCandidates(batch) {
          for (const { candidate } of batch) {
            session.candidatesTaken++;
            const cert = /x-cert (sha-256 [0-9A-F:]+)$/.exec(candidate);
            if (cert) session.presented = cert[1]!;
          }
          maybeConnect();
        },
        async remoteFingerprint() {
          return layer.blind ? null : session.presented;
        },
        admit() {
          session.admitted = true;
        },
        setMicrophone(on) {
          session.microphone = on;
        },
        setIceServers(next) {
          session.iceServers = next;
        },
        camera() {
          return session.camera;
        },
        async setCamera(on) {
          if (on && layer.refuseCamera) throw new Error("NotAllowedError");
          session.camera = on;
        },
        async switchCamera() {
          if (session.camera) session.cameraSwitches++;
        },
        close() {
          session.closed = true;
        },
      };
    },
  };
  return layer;
}
