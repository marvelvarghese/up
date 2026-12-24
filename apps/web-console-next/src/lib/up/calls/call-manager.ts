/**
 * A device's part in calls (up-calls CL-1; design:
 * specs/epics/up-calls/design.md §3): the state machine that turns signals
 * (./wire.ts) and the person's taps into one call at a time, and that knows
 * about the calls it is not part of (answered on another of the member's
 * devices, missed while this one was away) well enough to say what happened.
 *
 * It owns no network and no WebRTC: signals go out through `CallHost`
 * (./host.ts, the messenger), media is a `CallMediaLayer` (./media.ts), ICE
 * servers come from a `RelaySource` (./relay.ts), and time and timers are
 * injected. So every rule below runs in a unit test.
 *
 * ONE CALL AT A TIME. A device in a call (ringing, connecting or talking)
 * answers any other offer "busy".
 *
 * WHO MAY SAY WHAT. A call lives in a direct conversation; the server lets
 * only its two members send there, and names the sending device on every
 * envelope. On top of that: the called device holds the call to the device
 * that sent the offer, the calling device to the device whose answer it
 * took, and nothing from any other device moves the call after that.
 *
 * NOTHING IS HEARD BEFORE THE CHECK. A description is refused unless it
 * presents exactly the certificate fingerprint the signal states
 * (./fingerprint.ts); an answer must repeat the fingerprint of the offer it
 * answers; and once the connection is up, the certificate the other side
 * really presented is compared with the one stated inside the Signal
 * session, where the platform can tell. Only then is `admit()` called.
 */
import type { CallHost, ReceivedCall } from "./host";
import { sdpMatchesFingerprint } from "./fingerprint";
import type { CallMediaLayer, CallMediaSession, CallMediaState, LocalDescription } from "./media";
import type { RelayInfo, RelaySource } from "./relay";
import { CallSendError, sendCallSignal } from "./send";
import type { CallCandidate, CallMedia, CallSignal, HangupReason } from "./wire";

export type CallDirection = "outgoing" | "incoming";

/**
 *   outgoing    this device is calling; nobody has answered
 *   incoming    this device is ringing
 *   connecting  answered; the media is finding its way
 *   connected   verified and talking
 *   ended       over, see `end`
 */
export type CallPhase = "outgoing" | "incoming" | "connecting" | "connected" | "ended";

/** Why a call this device was part of is over. Data, worded when drawn. */
export type CallEnd =
  /** Hung up after it was answered. */
  | "ended"
  /** This device gave up before an answer. */
  | "cancelled"
  | "declined"
  | "busy"
  /** This device called and nobody answered. */
  | "no-answer"
  /** This device rang and nobody picked up here. */
  | "missed"
  | "answered-elsewhere"
  | "declined-elsewhere"
  /** The media could not connect, or broke. `relay` says whether a relay was there to help. */
  | "failed"
  /** A fingerprint did not match: nothing was played. */
  | "unverified"
  /** The microphone or camera could not be used. */
  | "no-media"
  /** The call could not be sent. */
  | "unreachable"
  /** Sending waits for the member to look at this person's changed security code. */
  | "blocked"
  /** Both called at once; this call gave way to the other. */
  | "glare";

export interface CallView {
  callId: string;
  conversationId: string;
  peerUserId: string;
  direction: CallDirection;
  media: CallMedia;
  phase: CallPhase;
  /** Outgoing: a device of the person called says it is ringing. */
  ringing: boolean;
  /** This side's microphone is muted. */
  muted: boolean;
  /** This side's camera is on. */
  localVideo: boolean;
  /** The other side says its camera is on. */
  remoteVideo: boolean;
  /** This device's clock, ms. */
  startedAt: number;
  connectedAt: number | null;
  endedAt: number | null;
  end: CallEnd | null;
  /** Whether a relay was available for this call; null until asked. */
  relay: RelayInfo["relay"] | null;
  /**
   * How the other side's certificate was checked once connected:
   * "certificate" (this device compared the one presented), "description"
   * (the platform cannot show it; its own check against the description
   * stands), null before.
   */
  verified: "certificate" | "description" | null;
}

/** How a call went, for the thread's notice (CL-2). One per call per device. */
export type CallOutcome = "completed" | "missed" | "declined" | "cancelled" | "no-answer" | "busy" | "failed";

export interface CallLogEntry {
  callId: string;
  conversationId: string;
  peerUserId: string;
  direction: CallDirection;
  media: CallMedia;
  outcome: CallOutcome;
  /** Placed, answered or declined on another of this member's devices. */
  elsewhere: boolean;
  /** When the call was offered, ISO 8601: the server's time where known. */
  at: string;
  durationSeconds: number | null;
}

export type CallEvent = { type: "call"; call: CallView } | { type: "log"; entry: CallLogEntry };

export interface CallTimings {
  /** How long a call rings before the caller gives up. */
  ringMs: number;
  /** How long a called device keeps ringing past that, waiting for the caller's own "timeout". */
  ringGraceMs: number;
  /** From the answer to connected media. */
  connectMs: number;
  /** How long a connected call may lose its media before it is ended. */
  reconnectMs: number;
  /** How long to wait for the rest of a backlog before calling an old offer missed. */
  settleMs: number;
  /** How long to wait for the server's clock before trusting this device's. */
  clockWaitMs: number;
  /** A relayed call renews its credential this long before it runs out, and never sooner than `relayRenewFloorMs` from now. */
  relayRenewLeadMs: number;
  relayRenewFloorMs: number;
}

export const CALL_TIMINGS: CallTimings = {
  ringMs: 60_000,
  ringGraceMs: 5_000,
  connectMs: 30_000,
  reconnectMs: 15_000,
  settleMs: 3_000,
  clockWaitMs: 3_000,
  relayRenewLeadMs: 10 * 60_000,
  relayRenewFloorMs: 30_000,
};

/** One person can make a device ring this many times in the window; further calls are recorded as missed without ringing. */
export const RING_LIMIT = { count: 10, windowMs: 10 * 60_000 } as const;
/** Candidates kept while they cannot be used yet. */
const MAX_BUFFERED_CANDIDATES = 200;
/** Calls this device watches without being part of. */
const MAX_OBSERVED = 32;
const MAX_FINISHED = 200;

export class CallError extends Error {
  constructor(readonly code: "busy" | "unavailable" | "blocked") {
    super(code);
    this.name = "CallError";
  }
}

export interface CallManagerDeps {
  host: CallHost;
  media: CallMediaLayer;
  relay: RelaySource;
  /** The member asked for calls to go through the relay only (design §5.6). Read when a call opens its media. */
  relayOnly?: () => boolean;
  timings?: Partial<CallTimings>;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Active {
  view: CallView;
  /** Server time of the offer, ms; this device's best guess for a call it placed. */
  offeredAt: number;
  session: CallMediaSession | null;
  local: LocalDescription | null;
  /** Incoming: the offer as it arrived. */
  offer: { sdp: string; fingerprint: string } | null;
  /** The fingerprint the other side stated inside the Signal session. */
  remoteFingerprint: string | null;
  /** The one device of the other member this call is held to (`dev_…`). */
  peerDeviceId: string | null;
  /** The offer is on its way to the server, or there. */
  offerPosting: boolean;
  offerSent: boolean;
  /** The reason to take the offer back with, if the call ended while it was being posted. */
  takeBack: HangupReason | null;
  /** The other side's description is set: candidates can be applied. */
  remoteReady: boolean;
  inbound: { deviceId: string; batch: CallCandidate[] }[];
  /** The other side can use candidates now (it has this side's description). */
  canSendCandidates: boolean;
  outbound: CallCandidate[];
  ringTimer: unknown;
  connectTimer: unknown;
  reconnectTimer: unknown;
  renewTimer: unknown;
}

interface Observed {
  callId: string;
  conversationId: string;
  peerUserId: string;
  media: CallMedia;
  direction: CallDirection;
  offeredAt: number;
  callerDeviceId: string;
  answeredAt: number | null;
  answeredBy: string | null;
  timer: unknown;
}

export class CallManager {
  private readonly listeners = new Set<(event: CallEvent) => void>();
  private readonly timings: CallTimings;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly unlisten: () => void;
  private active: Active | null = null;
  private readonly observed = new Map<string, Observed>();
  private readonly finished = new Set<string>();
  private readonly rung = new Map<string, number[]>();
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly deps: CallManagerDeps) {
    this.timings = { ...CALL_TIMINGS, ...deps.timings };
    this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.unlisten = deps.host.listen((received) => {
      void this.receive(received);
    });
  }

  subscribe(listener: (event: CallEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The call this device is part of, if any. */
  current(): CallView | null {
    return this.active ? { ...this.active.view } : null;
  }

  /** Signals are taken one at a time, in the order they arrived. Resolves when this one has been. */
  receive(received: ReceivedCall): Promise<void> {
    const run = this.queue.then(() => (this.stopped ? undefined : this.handle(received)));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Everything received so far has been handled (not: every send has landed). */
  idle(): Promise<void> {
    return this.queue;
  }

  // -- what the person does ----------------------------------------------------

  /** Call the other member of a direct conversation. Resolves as soon as the call exists; it is placed in the background. */
  async start(conversationId: string, media: CallMedia): Promise<CallView> {
    const host = this.deps.host;
    if (this.active) throw new CallError("busy");
    const conversation = host.conversation(conversationId);
    if (!conversation || conversation.kind !== "direct" || conversation.left) throw new CallError("unavailable");
    const peer = conversation.peerUserId;
    if (!peer || peer === host.userId) throw new CallError("unavailable");
    if (host.blocked(conversation)) throw new CallError("blocked");
    const now = host.now();
    const active = this.begin(
      { callId: host.newId(), conversationId, peerUserId: peer, direction: "outgoing", media, phase: "outgoing", startedAt: now },
      this.deps.relay.serverNow(),
    );
    this.emitCall(active);
    void this.place(active);
    return { ...active.view };
  }

  /** Answer the call that is ringing here. A video call is answered with the camera on unless `video` is false. */
  accept(callId: string, options: { video?: boolean } = {}): void {
    const active = this.active;
    if (!active || active.view.callId !== callId || active.view.phase !== "incoming") return;
    this.clear(active, "ringTimer");
    active.view.phase = "connecting";
    this.emitCall(active);
    void this.answer(active, options.video ?? active.view.media === "video");
  }

  /** Decline the call that is ringing here: it stops ringing on every device, and the caller is told. */
  decline(callId: string): void {
    const active = this.active;
    if (!active || active.view.callId !== callId || active.view.phase !== "incoming") return;
    this.end(active, "declined", "declined");
  }

  /** Hang up, cancel, or (while ringing) decline. */
  hangup(callId: string): void {
    const active = this.active;
    if (!active || active.view.callId !== callId) return;
    const { phase, direction } = active.view;
    if (phase === "incoming") return this.decline(callId);
    if (phase === "outgoing") return this.end(active, "cancelled", "cancelled");
    if (phase === "connected") return this.end(active, "ended", "ended");
    // Answered but not connected yet.
    this.end(active, direction === "outgoing" ? "cancelled" : "ended", "ended");
  }

  /** Mute or unmute this side's microphone, at any point of the call. */
  setMuted(callId: string, muted: boolean): void {
    const active = this.active;
    if (!active || active.view.callId !== callId || active.view.muted === muted) return;
    active.view.muted = muted;
    active.session?.setMicrophone(!muted);
    this.emitCall(active);
  }

  /**
   * Turn this side's camera on or off during a call (CL-3). Resolves to
   * whether the camera is on afterwards: false when it could not be used.
   */
  async setVideo(callId: string, on: boolean): Promise<boolean> {
    const active = this.active;
    if (!active || active.view.callId !== callId || !active.session) return false;
    const session = active.session;
    try {
      await session.setCamera(on);
    } catch {
      // The camera was refused or is missing: the call goes on as it was.
    }
    if (!this.isCurrent(active)) return false;
    const now = session.camera();
    if (now !== active.view.localVideo) {
      active.view.localVideo = now;
      if (now) active.view.media = "video";
      this.emitCall(active);
      // Before an answer exists the other side learns it from the offer or the answer itself.
      if (active.view.phase === "connecting" || active.view.phase === "connected") {
        void this.send(active, { type: "media", video: now }).catch(() => undefined);
      }
    }
    return now;
  }

  /** Use the other camera. */
  async switchCamera(callId: string): Promise<void> {
    const active = this.active;
    if (!active || active.view.callId !== callId || !active.session || !active.view.localVideo) return;
    await active.session.switchCamera().catch(() => undefined);
  }

  /** Drop everything without telling anyone (the tab is going away). */
  stop(): void {
    this.stopped = true;
    this.unlisten();
    const active = this.active;
    if (active) {
      this.clearAll(active);
      active.session?.close();
      this.active = null;
    }
    for (const observed of this.observed.values()) this.clearTimer(observed.timer);
    this.observed.clear();
    this.listeners.clear();
  }

  // -- placing and answering -----------------------------------------------------

  private begin(view: Pick<CallView, "callId" | "conversationId" | "peerUserId" | "direction" | "media" | "phase" | "startedAt">, offeredAt: number): Active {
    const active: Active = {
      view: { ...view, ringing: false, muted: false, localVideo: false, remoteVideo: false, connectedAt: null, endedAt: null, end: null, relay: null, verified: null },
      offeredAt,
      session: null,
      local: null,
      offer: null,
      remoteFingerprint: null,
      peerDeviceId: null,
      offerPosting: false,
      offerSent: false,
      takeBack: null,
      remoteReady: false,
      inbound: [],
      canSendCandidates: false,
      outbound: [],
      ringTimer: null,
      connectTimer: null,
      reconnectTimer: null,
      renewTimer: null,
    };
    this.active = active;
    return active;
  }

  private isCurrent(active: Active): boolean {
    return this.active === active;
  }

  private async open(active: Active, wantCamera: boolean): Promise<CallMediaSession | null> {
    const relay = await this.deps.relay.get();
    if (!this.isCurrent(active)) return null;
    active.view.relay = relay.relay;
    let session: CallMediaSession;
    try {
      session = await this.deps.media.open({
        callId: active.view.callId,
        media: wantCamera ? "video" : "audio",
        iceServers: relay.iceServers,
        relayOnly: this.deps.relayOnly?.() ?? false,
        events: {
          candidates: (batch) => this.onLocalCandidates(active, batch),
          state: (state) => void this.onMediaState(active, state),
        },
      });
    } catch {
      if (this.isCurrent(active)) this.end(active, "no-media", active.view.direction === "incoming" ? "failed" : null);
      return null;
    }
    if (!this.isCurrent(active)) {
      session.close();
      return null;
    }
    active.session = session;
    active.view.localVideo = session.camera();
    // The person may have muted while the microphone was still being opened.
    if (active.view.muted) session.setMicrophone(false);
    this.scheduleRenewal(active, relay);
    return session;
  }

  /** A relay credential must be valid for as long as the call uses the relay: renew it before it runs out. */
  private scheduleRenewal(active: Active, relay: RelayInfo): void {
    this.clear(active, "renewTimer");
    if (relay.relay !== "ok" || relay.expiresAt === null) return;
    const wait = Math.max(relay.expiresAt - this.deps.host.now() - this.timings.relayRenewLeadMs, this.timings.relayRenewFloorMs);
    active.renewTimer = this.setTimer(() => {
      active.renewTimer = null;
      void this.deps.relay.renew().then((next) => {
        if (!this.isCurrent(active) || !active.session) return;
        if (next.relay === "ok") active.session.setIceServers(next.iceServers);
        this.scheduleRenewal(active, next.relay === "ok" ? next : { ...relay, expiresAt: this.deps.host.now() + this.timings.relayRenewLeadMs + 60_000 });
      });
    }, wait);
  }

  private async place(active: Active): Promise<void> {
    const session = await this.open(active, active.view.media === "video");
    if (!session) return;
    // A video call whose camera could not be opened is placed as a voice call.
    if (active.view.media === "video" && !session.camera()) active.view.media = "audio";
    this.emitCall(active);
    let local: LocalDescription;
    try {
      local = await session.createOffer();
    } catch {
      if (this.isCurrent(active)) this.end(active, "failed", null);
      return;
    }
    if (!this.isCurrent(active)) return;
    if (!sdpMatchesFingerprint(local.sdp, local.fingerprint)) return this.end(active, "failed", null);
    active.local = local;
    active.offerPosting = true;
    try {
      const sent = await this.send(active, { type: "offer", media: active.view.media, sdp: local.sdp, fingerprint: local.fingerprint });
      active.offerSent = true;
      if (sent.sentAt) active.offeredAt = Date.parse(sent.sentAt);
    } catch (error) {
      active.offerPosting = false;
      if (this.isCurrent(active)) this.end(active, error instanceof CallSendError && error.code === "blocked" ? "blocked" : "unreachable", null);
      return;
    }
    if (!this.isCurrent(active)) {
      // The call ended while its offer was on the way: take the offer back.
      void this.send(active, { type: "hangup", reason: active.takeBack ?? "cancelled" }).catch(() => undefined);
      return;
    }
    active.ringTimer = this.setTimer(() => {
      if (this.isCurrent(active) && active.view.phase === "outgoing") this.end(active, "no-answer", "timeout");
    }, this.timings.ringMs);
  }

  private async answer(active: Active, wantCamera: boolean): Promise<void> {
    const session = await this.open(active, wantCamera);
    if (!session) return;
    this.emitCall(active);
    let local: LocalDescription;
    try {
      local = await session.acceptOffer(active.offer!.sdp);
    } catch {
      if (this.isCurrent(active)) this.end(active, "failed", "failed");
      return;
    }
    if (!this.isCurrent(active)) return;
    if (!sdpMatchesFingerprint(local.sdp, local.fingerprint)) return this.end(active, "failed", "failed");
    active.local = local;
    this.remoteIsReady(active);
    try {
      await this.send(active, { type: "answer", sdp: local.sdp, fingerprint: local.fingerprint, offerFingerprint: active.offer!.fingerprint, video: session.camera() });
    } catch {
      if (this.isCurrent(active)) this.end(active, "unreachable", null);
      return;
    }
    if (!this.isCurrent(active)) return;
    // Until here the caller's own ring time bounds the wait (the person may still be allowing the microphone).
    if (active.view.phase === "connecting") this.startConnectTimer(active);
    this.candidatesMayGo(active);
  }

  private send(active: Active, signal: CallSignal): Promise<{ sentAt: string | null }> {
    return sendCallSignal(this.deps.host, active.view.conversationId, active.view.callId, signal);
  }

  private sendFor(conversationId: string, callId: string, signal: CallSignal): void {
    void sendCallSignal(this.deps.host, conversationId, callId, signal).catch(() => undefined);
  }

  // -- candidates ----------------------------------------------------------------

  private onLocalCandidates(active: Active, batch: CallCandidate[]): void {
    if (!this.isCurrent(active) || batch.length === 0) return;
    if (!active.canSendCandidates) {
      active.outbound.push(...batch);
      if (active.outbound.length > MAX_BUFFERED_CANDIDATES) active.outbound.splice(0, active.outbound.length - MAX_BUFFERED_CANDIDATES);
      return;
    }
    this.sendCandidates(active, batch);
  }

  private sendCandidates(active: Active, batch: CallCandidate[]): void {
    for (let i = 0; i < batch.length; i += 32) {
      void this.send(active, { type: "candidates", candidates: batch.slice(i, i + 32) }).catch(() => undefined);
    }
  }

  private candidatesMayGo(active: Active): void {
    active.canSendCandidates = true;
    const waiting = active.outbound.splice(0);
    if (waiting.length) this.sendCandidates(active, waiting);
  }

  private remoteIsReady(active: Active): void {
    active.remoteReady = true;
    const waiting = active.inbound.splice(0);
    for (const { deviceId, batch } of waiting) {
      if (deviceId === active.peerDeviceId) void active.session?.addCandidates(batch).catch(() => undefined);
    }
  }

  // -- media -------------------------------------------------------------------

  private startConnectTimer(active: Active): void {
    active.connectTimer = this.setTimer(() => {
      if (this.isCurrent(active) && active.view.phase === "connecting") this.end(active, "failed", "failed");
    }, this.timings.connectMs);
  }

  private async onMediaState(active: Active, state: CallMediaState): Promise<void> {
    if (!this.isCurrent(active)) return;
    const phase = active.view.phase;
    if (state === "failed") {
      if (phase === "connecting" || phase === "connected") this.end(active, "failed", "failed");
      return;
    }
    if (state === "disconnected") {
      if (phase !== "connected" || active.reconnectTimer) return;
      active.reconnectTimer = this.setTimer(() => {
        if (this.isCurrent(active)) this.end(active, "failed", "failed");
      }, this.timings.reconnectMs);
      return;
    }
    // connected
    this.clear(active, "reconnectTimer");
    if (phase !== "connecting" || !active.session) return;
    let presented: string | null;
    try {
      presented = await active.session.remoteFingerprint();
    } catch {
      presented = null;
    }
    if (!this.isCurrent(active) || active.view.phase !== "connecting") return;
    if (!active.remoteFingerprint || (presented !== null && presented !== active.remoteFingerprint)) {
      // Not the certificate named inside the Signal session: nothing is played.
      return this.end(active, "unverified", "failed");
    }
    active.view.verified = presented !== null ? "certificate" : "description";
    this.clear(active, "connectTimer");
    active.session.admit();
    active.view.phase = "connected";
    active.view.connectedAt = this.deps.host.now();
    this.emitCall(active);
  }

  // -- signals ------------------------------------------------------------------

  private async handle(received: ReceivedCall): Promise<void> {
    const { payload } = received;
    const conversation = this.deps.host.conversation(payload.conversationId);
    // Calls are between the two members of a direct conversation, and nowhere else.
    if (!conversation || conversation.kind !== "direct" || !conversation.peerUserId) return;
    if (!received.fromSelf && received.senderUserId !== conversation.peerUserId) return;
    const signal = payload.signal;
    switch (signal.type) {
      case "offer":
        return this.onOffer(received, signal, conversation.peerUserId);
      case "answer":
        return this.onAnswer(received, signal);
      case "hangup":
        return this.onHangup(received, signal);
      case "ringing":
        return this.onRinging(received);
      case "candidates":
        return this.onCandidates(received, signal.candidates);
      case "media":
        return this.onMedia(received, signal.video);
    }
  }

  private known(callId: string): boolean {
    return this.finished.has(callId) || this.active?.view.callId === callId || this.observed.has(callId);
  }

  private at(received: ReceivedCall): number {
    const at = received.receivedAt ? Date.parse(received.receivedAt) : NaN;
    return Number.isNaN(at) ? this.deps.relay.serverNow() : at;
  }

  private async onOffer(received: ReceivedCall, offer: Extract<CallSignal, { type: "offer" }>, peerUserId: string): Promise<void> {
    const { callId, conversationId } = received.payload;
    if (this.known(callId)) return;
    // Only a stored offer rings: it carries the server's time, and it reaches the member's other devices.
    if (received.receivedAt === null) return;
    const base = { callId, conversationId, peerUserId, media: offer.media, callerDeviceId: received.senderDeviceId };

    if (received.fromSelf) {
      // Placed on another of this member's devices: watched, never rung.
      this.observe({ ...base, direction: "outgoing", offeredAt: this.at(received) }, this.timings.ringMs + this.timings.ringGraceMs);
      return;
    }
    // A blocked person's call never rings, leaves no notice, and is answered with nothing: no busy and no
    // decline, so from their side it is a call nobody picked up (up-safety SF-1, design §8).
    if (this.deps.host.personBlocked(peerUserId)) {
      this.finish(callId);
      return;
    }
    if (!sdpMatchesFingerprint(offer.sdp, offer.fingerprint)) {
      this.finish(callId);
      this.sendFor(conversationId, callId, { type: "hangup", reason: "failed" });
      return;
    }
    // Is it ringing now, or did it ring while this device was away? Ask the server's clock, not this one's.
    if (!this.deps.relay.clockKnown) await this.waitForClock();
    if (this.known(callId)) return;
    const offeredAt = this.at(received);
    const remaining = this.timings.ringMs - Math.max(0, this.deps.relay.serverNow() - offeredAt);
    if (remaining <= 0) {
      // Too old to ring. What became of it (answered elsewhere, missed) is in the signals that follow.
      this.observe({ ...base, direction: "incoming", offeredAt }, this.timings.settleMs);
      return;
    }

    const active = this.active;
    if (active && active.view.direction === "outgoing" && active.view.phase === "outgoing" && active.view.conversationId === conversationId) {
      // Both called each other at once. The call with the smaller id stands; both devices reach the same verdict.
      if (callId > active.view.callId) {
        this.finish(callId);
        return;
      }
      const wantedVideo = active.view.media === "video";
      this.end(active, "glare", "glare");
      this.ring(received, offer, base, offeredAt, remaining);
      // Answered the way this side meant to call: with its camera only if it had asked for video.
      this.accept(callId, { video: wantedVideo });
      return;
    }
    if (active) {
      this.finish(callId);
      this.sendFor(conversationId, callId, { type: "hangup", reason: "busy" });
      this.log({ ...base, direction: "incoming", outcome: "missed", elsewhere: false, offeredAt, durationSeconds: null });
      return;
    }
    if (!this.mayRing(peerUserId)) {
      this.finish(callId);
      this.log({ ...base, direction: "incoming", outcome: "missed", elsewhere: false, offeredAt, durationSeconds: null });
      return;
    }
    this.ring(received, offer, base, offeredAt, remaining);
  }

  private ring(
    received: ReceivedCall,
    offer: Extract<CallSignal, { type: "offer" }>,
    base: { callId: string; conversationId: string; peerUserId: string; media: CallMedia },
    offeredAt: number,
    remaining: number,
  ): void {
    const active = this.begin({ ...base, direction: "incoming", phase: "incoming", startedAt: this.deps.host.now() }, offeredAt);
    active.offer = { sdp: offer.sdp, fingerprint: offer.fingerprint };
    active.view.remoteVideo = offer.media === "video";
    active.remoteFingerprint = offer.fingerprint;
    active.peerDeviceId = received.senderDeviceId;
    // The timer first: a listener may answer or decline the call the moment it hears of it (CL-4: the
    // person already pressed Accept on the system's call screen), and that must find the timer to clear.
    active.ringTimer = this.setTimer(() => {
      if (this.isCurrent(active) && active.view.phase === "incoming") this.end(active, "missed", null);
    }, remaining + this.timings.ringGraceMs);
    this.emitCall(active);
    if (this.isCurrent(active)) void this.send(active, { type: "ringing" }).catch(() => undefined);
  }

  private mayRing(userId: string): boolean {
    const now = this.deps.host.now();
    const recent = (this.rung.get(userId) ?? []).filter((at) => now - at < RING_LIMIT.windowMs);
    if (recent.length >= RING_LIMIT.count) {
      this.rung.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.rung.set(userId, recent);
    return true;
  }

  private waitForClock(): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.setTimer(resolve, this.timings.clockWaitMs);
      void this.deps.relay
        .get()
        .catch(() => undefined)
        .then(() => {
          this.clearTimer(timer);
          resolve();
        });
    });
  }

  private onAnswer(received: ReceivedCall, answer: Extract<CallSignal, { type: "answer" }>): void {
    const { callId } = received.payload;
    const active = this.active;
    if (!active || active.view.callId !== callId) {
      const observed = this.observed.get(callId);
      // The call's first answer is the one that counts; an answer never comes from the caller's side.
      if (observed && !observed.answeredAt && received.fromSelf !== (observed.direction === "outgoing")) {
        this.clearTimer(observed.timer);
        observed.timer = null;
        observed.answeredAt = this.at(received);
        observed.answeredBy = received.senderDeviceId;
      }
      return;
    }
    if (received.fromSelf) {
      // Another of this member's devices picked up. If this one is still ringing, it stops and watches.
      if (active.view.direction === "incoming" && active.view.phase === "incoming") this.handOver(active, received);
      return;
    }
    if (active.view.direction !== "outgoing" || !active.local) return;
    if (active.view.phase !== "outgoing") {
      // A second device answered after the first: tell that one device it was not taken.
      if (active.peerDeviceId && active.peerDeviceId !== received.senderDeviceId) {
        void this.send(active, { type: "hangup", reason: "ended", device: received.senderDeviceNumber }).catch(() => undefined);
      }
      return;
    }
    if (answer.offerFingerprint !== active.local.fingerprint || !sdpMatchesFingerprint(answer.sdp, answer.fingerprint)) {
      return this.end(active, "unverified", "failed");
    }
    active.peerDeviceId = received.senderDeviceId;
    active.remoteFingerprint = answer.fingerprint;
    active.view.remoteVideo = answer.video === true;
    if (answer.video) active.view.media = "video";
    this.clear(active, "ringTimer");
    active.view.phase = "connecting";
    this.emitCall(active);
    this.startConnectTimer(active);
    void (async () => {
      try {
        await active.session!.acceptAnswer(answer.sdp);
      } catch {
        if (this.isCurrent(active)) this.end(active, "failed", "failed");
        return;
      }
      if (!this.isCurrent(active)) return;
      this.remoteIsReady(active);
      this.candidatesMayGo(active);
    })();
  }

  /** This device stops being part of a call another of the member's devices took; it watches for the end. */
  private handOver(active: Active, received: ReceivedCall): void {
    const { callId, conversationId, peerUserId, media } = active.view;
    const callerDeviceId = active.peerDeviceId!;
    const offeredAt = active.offeredAt;
    this.end(active, "answered-elsewhere", null, false);
    this.finished.delete(callId);
    const observed = this.observe({ callId, conversationId, peerUserId, media, direction: "incoming", offeredAt, callerDeviceId }, 0);
    this.clearTimer(observed.timer);
    observed.timer = null;
    observed.answeredAt = this.at(received);
    observed.answeredBy = received.fromSelf ? received.senderDeviceId : null;
  }

  private onRinging(received: ReceivedCall): void {
    const active = this.active;
    if (received.fromSelf || !active || active.view.callId !== received.payload.callId) return;
    if (active.view.direction !== "outgoing" || active.view.phase !== "outgoing" || active.view.ringing) return;
    active.view.ringing = true;
    this.emitCall(active);
  }

  /** The other side's camera went on or off. Only the device this call is held to may say so. */
  private onMedia(received: ReceivedCall, video: boolean): void {
    const active = this.active;
    if (received.fromSelf || !active || active.view.callId !== received.payload.callId) return;
    if (!active.peerDeviceId || received.senderDeviceId !== active.peerDeviceId) return;
    if (active.view.remoteVideo === video) return;
    active.view.remoteVideo = video;
    if (video) active.view.media = "video";
    this.emitCall(active);
  }

  private onCandidates(received: ReceivedCall, batch: CallCandidate[]): void {
    const active = this.active;
    if (received.fromSelf || !active || active.view.callId !== received.payload.callId) return;
    if (active.peerDeviceId && received.senderDeviceId !== active.peerDeviceId) return;
    if (!active.remoteReady || !active.peerDeviceId) {
      const held = active.inbound.reduce((n, entry) => n + entry.batch.length, 0);
      if (held + batch.length <= MAX_BUFFERED_CANDIDATES) active.inbound.push({ deviceId: received.senderDeviceId, batch });
      return;
    }
    void active.session?.addCandidates(batch).catch(() => undefined);
  }

  private onHangup(received: ReceivedCall, hangup: Extract<CallSignal, { type: "hangup" }>): void {
    const { callId } = received.payload;
    const active = this.active;
    if (hangup.device !== undefined) {
      // For one device of the member it was sent to: this one answered, and another was taken.
      if (received.fromSelf || hangup.device !== this.deps.host.deviceNumber) return;
      if (active && active.view.callId === callId && active.view.direction === "incoming" && received.senderDeviceId === active.peerDeviceId) {
        this.handOver(active, received);
      }
      return;
    }
    if (active && active.view.callId === callId) {
      const phase = active.view.phase;
      if (active.view.direction === "outgoing") {
        // Another of the caller's own devices cannot end this device's call.
        if (received.fromSelf) return;
        // Before an answer any device of the person called may decline; after it, only the one that answered.
        if (active.peerDeviceId && received.senderDeviceId !== active.peerDeviceId) return;
        if (phase === "connected") return this.end(active, "ended", null);
        const end: CallEnd = hangup.reason === "declined" ? "declined" : hangup.reason === "busy" ? "busy" : phase === "connecting" && hangup.reason === "ended" ? "ended" : "failed";
        return this.end(active, end, null);
      }
      if (received.fromSelf) {
        // Declined, or answered "busy", on another of this member's devices while it rings here.
        if (phase !== "incoming") return;
        return this.end(active, hangup.reason === "declined" ? "declined-elsewhere" : "missed", null);
      }
      if (received.senderDeviceId !== active.peerDeviceId) return;
      if (phase === "incoming") return this.end(active, hangup.reason === "glare" ? "glare" : "missed", null);
      return this.end(active, phase === "connected" || hangup.reason === "ended" ? "ended" : "failed", null);
    }
    const observed = this.observed.get(callId);
    if (observed) this.resolveObserved(observed, received, hangup.reason);
  }

  // -- calls this device only watches ----------------------------------------------

  private observe(call: Omit<Observed, "answeredAt" | "answeredBy" | "timer">, resolveInMs: number): Observed {
    const observed: Observed = { ...call, answeredAt: null, answeredBy: null, timer: null };
    this.observed.set(call.callId, observed);
    // Nothing more was heard: an incoming call was missed; one placed elsewhere was not answered.
    observed.timer = this.setTimer(() => {
      if (this.observed.get(call.callId) !== observed || observed.answeredAt) return;
      this.dropObserved(observed);
      this.logObserved(observed, observed.direction === "incoming" ? "missed" : "no-answer", observed.direction === "outgoing", null);
    }, resolveInMs);
    if (this.observed.size > MAX_OBSERVED) {
      const oldest = this.observed.values().next().value as Observed;
      this.dropObserved(oldest);
      if (oldest.answeredAt) this.logObserved(oldest, "completed", true, null);
    }
    return observed;
  }

  private dropObserved(observed: Observed): void {
    this.clearTimer(observed.timer);
    this.observed.delete(observed.callId);
    this.finish(observed.callId);
  }

  private resolveObserved(observed: Observed, received: ReceivedCall, reason: HangupReason): void {
    const fromCaller = received.senderDeviceId === observed.callerDeviceId;
    if (observed.answeredAt) {
      // Once answered, only the two devices in the call can end it.
      if (!fromCaller && (observed.answeredBy === null ? !received.fromSelf : received.senderDeviceId !== observed.answeredBy)) return;
      this.dropObserved(observed);
      const seconds = Math.max(0, Math.round((this.at(received) - observed.answeredAt) / 1000));
      return this.logObserved(observed, reason === "failed" ? "failed" : "completed", true, reason === "failed" ? null : seconds);
    }
    this.dropObserved(observed);
    if (reason === "glare") return;
    if (observed.direction === "incoming") {
      if (!received.fromSelf) return this.logObserved(observed, "missed", false, null);
      return this.logObserved(observed, reason === "declined" ? "declined" : "missed", reason === "declined", null);
    }
    const outcome: CallOutcome = received.fromSelf
      ? reason === "cancelled" ? "cancelled" : reason === "timeout" ? "no-answer" : "failed"
      : reason === "declined" ? "declined" : reason === "busy" ? "busy" : "failed";
    this.logObserved(observed, outcome, true, null);
  }

  private logObserved(observed: Observed, outcome: CallOutcome, elsewhere: boolean, durationSeconds: number | null): void {
    const { callId, conversationId, peerUserId, direction, media, offeredAt } = observed;
    this.log({ callId, conversationId, peerUserId, direction, media, outcome, elsewhere, offeredAt, durationSeconds });
  }

  // -- ending ------------------------------------------------------------------

  private finish(callId: string): void {
    this.finished.add(callId);
    if (this.finished.size > MAX_FINISHED) this.finished.delete(this.finished.values().next().value as string);
  }

  private clear(active: Active, timer: "ringTimer" | "connectTimer" | "reconnectTimer" | "renewTimer"): void {
    if (active[timer] !== null) this.clearTimer(active[timer]);
    active[timer] = null;
  }

  private clearAll(active: Active): void {
    this.clear(active, "ringTimer");
    this.clear(active, "connectTimer");
    this.clear(active, "reconnectTimer");
    this.clear(active, "renewTimer");
  }

  /** End the call this device is part of. `signal`: what to tell the other devices, or null to tell nobody. */
  private end(active: Active, end: CallEnd, signal: HangupReason | null, log = true): void {
    if (!this.isCurrent(active)) return;
    this.clearAll(active);
    active.session?.close();
    this.active = null;
    this.finish(active.view.callId);
    const now = this.deps.host.now();
    active.view = { ...active.view, phase: "ended", end, endedAt: now };
    if (signal) {
      // An incoming call can always be answered with a hang-up; an outgoing one only once its offer exists.
      if (active.view.direction === "incoming" || active.offerSent) {
        void this.send(active, { type: "hangup", reason: signal }).catch(() => undefined);
      } else if (active.offerPosting) {
        active.takeBack = signal;
      }
    }
    this.emitCall(active);
    const outcome = log ? outcomeOf(active.view) : null;
    if (outcome) {
      const { callId, conversationId, peerUserId, direction, media, connectedAt } = active.view;
      this.log({
        callId,
        conversationId,
        peerUserId,
        direction,
        media,
        outcome,
        elsewhere: end === "declined-elsewhere",
        offeredAt: active.offeredAt,
        durationSeconds: connectedAt !== null && outcome === "completed" ? Math.max(0, Math.round((now - connectedAt) / 1000)) : null,
      });
    }
  }

  private emitCall(active: Active): void {
    const call = { ...active.view };
    for (const listener of [...this.listeners]) listener({ type: "call", call });
  }

  private log(entry: Omit<CallLogEntry, "at"> & { offeredAt: number; callerDeviceId?: string }): void {
    const { offeredAt, callerDeviceId: _unused, ...rest } = entry;
    void _unused;
    const logged: CallLogEntry = { ...rest, at: new Date(offeredAt).toISOString() };
    for (const listener of [...this.listeners]) listener({ type: "log", entry: logged });
  }
}

/** What the thread's notice says about a call this device was part of; null when it says nothing. */
function outcomeOf(view: CallView): CallOutcome | null {
  switch (view.end) {
    case "ended":
      return view.connectedAt !== null ? "completed" : view.direction === "outgoing" ? "cancelled" : "missed";
    case "cancelled":
      return "cancelled";
    case "declined":
    case "declined-elsewhere":
      return "declined";
    case "busy":
      return "busy";
    case "no-answer":
      return "no-answer";
    case "missed":
      return "missed";
    case "failed":
    case "unverified":
    case "no-media":
    case "unreachable":
    case "blocked":
      return "failed";
    default:
      return null;
  }
}
