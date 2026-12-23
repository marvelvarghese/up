import type { CallView } from "@web-console-next/lib/up/calls/call-manager";
import { callCountsAsUnread, callNoticeId, callNoticeMessage, type CallNotice } from "@web-console-next/lib/up/calls/notice";
import { RelaySource } from "@web-console-next/lib/up/calls/relay";
import { CALL_STRINGS, callEndNeedsClosing, callNoticeText, callStatusText, formatCallDuration } from "@web-console-next/lib/up/calls/strings";
import { webRtcAvailable, webRtcMediaLayer } from "@web-console-next/lib/up/calls/webrtc";
import type { CallMediaLayer, CallMediaSession } from "@web-console-next/lib/up/calls/media";
import { previewOf } from "@web-console-next/lib/up/message-store";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";
import { QUICK, pause, phaseIs, phone, stopCalls, until, type Phone } from "./calls-harness";

// up-calls CL-2: what a voice call adds to the signalling: mute, the notice a
// call leaves in its thread, the words on the screens, the relay credential
// renewed while a call runs, and the media layer over RTCPeerConnection (here
// against a stand-in for the platform; the real one runs in e2e/calls-voice.spec.ts).

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopCalls();
  stopAll();
});

async function pair(s: FakeUpServer, timings = {}): Promise<{ asha: Phone; ben: Phone; conversationId: string }> {
  const asha = phone(s, await addDevice(s, ASHA), timings);
  const ben = phone(s, await addDevice(s, BEN), timings);
  const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
  return { asha, ben, conversationId };
}

async function connected(caller: Phone, callee: Phone, conversationId: string): Promise<string> {
  const call = await caller.calls.start(conversationId, "audio");
  await until(phaseIs(callee, "incoming"), "the call to ring");
  callee.calls.accept(call.callId);
  await until(phaseIs(caller, "connected"), "the caller to connect");
  await until(phaseIs(callee, "connected"), "the callee to connect");
  return call.callId;
}

const calls = async (who: Phone, conversationId: string) => (await thread(who.device, conversationId)).filter((message) => message.kind === "call");

describe("CL-2: mute", () => {
  it("mutes and unmutes the microphone without touching the call, and the screen knows", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const callId = await connected(asha, ben, conversationId);
    expect(asha.view()!.muted).toBe(false);
    expect(asha.session()!.microphone).toBe(true);
    asha.calls.setMuted(callId, true);
    expect(asha.view()).toMatchObject({ muted: true, phase: "connected" });
    expect(asha.session()!.microphone).toBe(false);
    // The other side is told nothing: silence is what it hears.
    expect(ben.view()!.muted).toBe(false);
    asha.calls.setMuted(callId, false);
    expect(asha.session()!.microphone).toBe(true);
    expect(asha.view()!.muted).toBe(false);
    // A mute for a call that is not this one changes nothing.
    asha.calls.setMuted("0".repeat(32), true);
    expect(asha.view()!.muted).toBe(false);
  });

  it("a mute pressed while the call is still being placed holds once the microphone opens", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "audio");
    asha.calls.setMuted(call.callId, true);
    await until(phaseIs(ben, "incoming"), "the call to ring");
    expect(asha.session()!.microphone).toBe(false);
    expect(asha.view()!.muted).toBe(true);
  });
});

describe("CL-2: what a thread keeps of a call", () => {
  it("a call that connected: one notice on each side, with who called, how it went and how long, and nothing unread", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const callId = await connected(asha, ben, conversationId);
    await pause(30);
    ben.calls.hangup(callId);
    await until(phaseIs(asha, "ended"), "the hang-up");
    await settle([asha.device, ben.device]);

    const [mine] = await calls(asha, conversationId);
    const [theirs] = await calls(ben, conversationId);
    expect(mine).toMatchObject({ id: callNoticeId(callId), kind: "call", mine: true, senderUserId: ASHA, call: { callId, media: "audio", direction: "outgoing", outcome: "completed", elsewhere: false } });
    expect(theirs).toMatchObject({ id: callNoticeId(callId), kind: "call", mine: false, senderUserId: ASHA, call: { direction: "incoming", outcome: "completed" } });
    expect(mine!.call!.durationSeconds).toBeGreaterThanOrEqual(0);
    // No sentence is stored: the words are made when the notice is drawn.
    expect(mine!.body).toBeUndefined();
    expect(previewOf(mine!, () => "x")).toBe("");
    expect(JSON.stringify([mine, theirs])).not.toMatch(/Voice|call,|Missed/);
    // The chat list's record carries the data too, and a call one took part in is not unread.
    const row = ben.device.store.conversation(conversationId)!;
    expect(row.last).toMatchObject({ kind: "call", preview: "", call: { outcome: "completed" } });
    expect(row.unread).toBe(0);
    // The notice sorts at the time the call was offered.
    expect(Date.parse(theirs!.sortAt)).toBeLessThanOrEqual(Date.now());
  });

  it("a missed call is unread on the device that missed it, unless the chat is open and visible", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const first = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    asha.calls.hangup(first.callId);
    await until(phaseIs(ben, "ended"), "the cancel");
    await until(() => ben.device.store.conversation(conversationId)!.unread === 1, "the missed call to count");
    expect(ben.device.store.conversation(conversationId)!.last).toMatchObject({ kind: "call", call: { outcome: "missed", direction: "incoming" } });
    expect((await calls(asha, conversationId))[0]!.call).toMatchObject({ outcome: "cancelled", direction: "outgoing" });
    expect(asha.device.store.conversation(conversationId)!.unread).toBe(0);

    // Ben opens the chat; a second missed call arrives while he is looking at it.
    ben.device.messenger.setViewing(conversationId);
    await until(() => ben.device.store.conversation(conversationId)!.unread === 0, "the chat to be read");
    const second = await asha.calls.start(conversationId, "audio");
    await until(() => ben.calls.current()?.callId === second.callId, "ringing again");
    asha.calls.hangup(second.callId);
    await until(() => ben.logs.length === 2, "the second missed call");
    await settle([ben.device]);
    expect(await calls(ben, conversationId)).toHaveLength(2);
    expect(ben.device.store.conversation(conversationId)!.unread).toBe(0);
  });

  it("writes a call's notice once, however often it is reported", async () => {
    const s = server();
    const { asha, conversationId } = await pair(s);
    const entry = { callId: "ab".repeat(16), conversationId, peerUserId: BEN, direction: "incoming" as const, media: "audio" as const, outcome: "missed" as const, elsewhere: false, at: new Date().toISOString(), durationSeconds: null };
    const message = callNoticeMessage(entry, ASHA);
    await asha.host.note(message, true);
    await asha.host.note(message, true);
    expect(await calls(asha, conversationId)).toHaveLength(1);
    expect(asha.device.store.conversation(conversationId)!.unread).toBe(1);
    // A notice for a chat this device does not have is dropped, not invented.
    await asha.host.note({ ...message, id: "call_x", conversationId: "cnv_ffffffffffffffffffffffffffffffff" }, true);
    expect(asha.device.store.conversation("cnv_ffffffffffffffffffffffffffffffff")).toBeNull();
  });

  it("a device that only watched the call (it was answered on another) keeps the same notice", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    const ben2 = phone(s, await addDevice(s, BEN, { sameIdentityAs: ben.device }));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const call = await asha.calls.start(conversationId, "audio");
    await until(() => phaseIs(ben, "incoming")() && phaseIs(ben2, "incoming")(), "both devices to ring");
    ben2.calls.accept(call.callId);
    await until(phaseIs(asha, "connected"), "the call to connect");
    asha.calls.hangup(call.callId);
    await until(() => ben.logs.length === 1, "the watching device to record the call");
    await settle([ben.device]);
    const [notice] = await calls(ben, conversationId);
    expect(notice!.call).toMatchObject({ direction: "incoming", outcome: "completed", elsewhere: true });
    expect(ben.device.store.conversation(conversationId)!.unread).toBe(0);
  });

  it("only a call nobody took counts as unread", () => {
    const base: CallNotice = { callId: "a".repeat(32), media: "audio", direction: "incoming", outcome: "missed", elsewhere: false, durationSeconds: null };
    expect(callCountsAsUnread(base)).toBe(true);
    expect(callCountsAsUnread({ ...base, outcome: "declined" })).toBe(false);
    expect(callCountsAsUnread({ ...base, outcome: "completed" })).toBe(false);
    expect(callCountsAsUnread({ ...base, direction: "outgoing", outcome: "no-answer" })).toBe(false);
  });
});

describe("CL-2: the words", () => {
  it("formats a call's length in digits", () => {
    expect(formatCallDuration(0)).toBe("0:00");
    expect(formatCallDuration(7.9)).toBe("0:07");
    expect(formatCallDuration(252)).toBe("4:12");
    expect(formatCallDuration(3_729)).toBe("1:02:09");
    expect(formatCallDuration(-5)).toBe("0:00");
  });

  it("words every notice whole, by direction, kind and outcome", () => {
    const text = (direction: CallNotice["direction"], outcome: CallNotice["outcome"], media: CallNotice["media"] = "audio", durationSeconds: number | null = null) =>
      callNoticeText({ direction, outcome, media, durationSeconds });
    expect(text("incoming", "missed")).toBe("Missed voice call");
    expect(text("incoming", "missed", "video")).toBe("Missed video call");
    expect(text("incoming", "declined")).toBe("Declined voice call");
    expect(text("outgoing", "cancelled")).toBe("Cancelled voice call");
    expect(text("outgoing", "no-answer")).toBe("Voice call, no answer");
    expect(text("outgoing", "declined")).toBe("Voice call, declined");
    expect(text("outgoing", "busy")).toBe("Voice call, busy");
    expect(text("outgoing", "failed")).toBe("Voice call did not connect");
    expect(text("incoming", "completed", "audio", 252)).toBe("Voice call, 4:12");
    expect(text("outgoing", "completed", "video", 61)).toBe("Video call, 1:01");
    // Answered on another device: the length may not be known.
    expect(text("incoming", "completed")).toBe("Voice call");
    for (const direction of ["incoming", "outgoing"] as const) {
      for (const outcome of ["completed", "missed", "declined", "cancelled", "no-answer", "busy", "failed"] as const) {
        for (const media of ["audio", "video"] as const) expect(text(direction, outcome, media).length).toBeGreaterThan(5);
      }
    }
  });

  it("says plainly why a call could not connect, and whether a relay was there", () => {
    const view = (patch: Partial<CallView>) => callStatusText({ phase: "ended", direction: "outgoing", media: "audio", ringing: false, end: "failed", relay: "ok", ...patch }, "0:00");
    expect(view({ relay: "ok" })).toBe(CALL_STRINGS.failed);
    expect(view({ relay: "not_configured" })).toBe(CALL_STRINGS.failedNoRelay);
    expect(view({ relay: null })).toBe(CALL_STRINGS.failedNoRelay);
    expect(view({ relay: "unavailable" })).toBe(CALL_STRINGS.failedRelayDown);
    expect(CALL_STRINGS.failedNoRelay).toContain("no relay");
    expect(view({ end: "unverified" })).toBe(CALL_STRINGS.unverified);
    expect(view({ end: "no-media" })).toBe(CALL_STRINGS.noMicrophone);
    expect(view({ end: "declined" })).toBe("Declined");
    expect(view({ end: "declined", direction: "incoming" })).toBe("Call declined");
    expect(view({ end: "no-answer" })).toBe("No answer");
    expect(view({ end: "answered-elsewhere", direction: "incoming" })).toBe("Answered on another device");
    expect(view({ phase: "outgoing", end: null })).toBe("Calling…");
    expect(view({ phase: "outgoing", end: null, ringing: true })).toBe("Ringing…");
    expect(view({ phase: "incoming", end: null, media: "video" })).toBe("Incoming video call");
    expect(view({ phase: "connected", end: null })).toBe("0:00");
    // What is explained stays until closed; the rest goes by itself.
    expect(["failed", "unverified", "no-media", "unreachable", "blocked"].every((end) => callEndNeedsClosing(end as never))).toBe(true);
    expect(["ended", "cancelled", "declined", "busy", "no-answer", "missed", "answered-elsewhere", null].some((end) => callEndNeedsClosing(end as never))).toBe(false);
  });
});

describe("CL-2: the relay while a call runs", () => {
  it("renews a relay credential before it runs out and hands the new one to the connection", async () => {
    const s = server();
    s.relay = "ok";
    const asha = phone(s, await addDevice(s, ASHA), { relayRenewLeadMs: 200, relayRenewFloorMs: 50 });
    const ben = phone(s, await addDevice(s, BEN));
    // A credential with 400 ms to live, then the server's usual two hours.
    let asked = 0;
    const short = new RelaySource({
      now: () => Date.now(),
      fetch: async () => {
        const answer = (s.route(ASHA, "POST", "/calls/relay-credentials", new URLSearchParams(), undefined, null) as unknown as { data: { serverTime: string; expiresAt: string } }).data;
        return (++asked === 1 ? { ...answer, expiresAt: new Date(Date.parse(answer.serverTime) + 400).toISOString() } : answer) as never;
      },
    });
    (asha.calls as unknown as { deps: { relay: RelaySource } }).deps.relay = short;
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await connected(asha, ben, conversationId);
    const first = asha.session()!.iceServers[1]!.username;
    await until(() => asha.session()!.iceServers[1]!.username !== first, "the credential to be renewed");
    expect(asked).toBe(2);
    expect(asha.view()!.phase).toBe("connected");
  });

  it("passes the member's \"always relay\" choice to the media layer when a call opens", async () => {
    const s = server();
    let relayOnly = true;
    const asha = phone(s, await addDevice(s, ASHA), {}, { relayOnly: () => relayOnly });
    const ben = phone(s, await addDevice(s, BEN));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const first = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    expect(asha.session()!.relayOnly).toBe(true);
    asha.calls.hangup(first.callId);
    await until(() => ben.calls.current() === null, "the cancel");
    relayOnly = false;
    await asha.calls.start(conversationId, "audio");
    await until(() => asha.media.sessions.length === 2, "the second call");
    expect(asha.session()!.relayOnly).toBe(false);
  });

  it("a call that fails with no relay says so on the screen's data", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA), QUICK);
    const ben = phone(s, await addDevice(s, BEN), QUICK);
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await connected(asha, ben, conversationId);
    asha.session()!.lose("failed");
    await until(phaseIs(asha, "ended"), "the call to end");
    expect(asha.view()).toMatchObject({ end: "failed", relay: "not_configured" });
    expect(callStatusText(asha.view()!, "")).toBe(CALL_STRINGS.failedNoRelay);
  });
});

// -- the media layer over RTCPeerConnection, against a stand-in for the platform --------------

class StubTrack {
  enabled = true;
  stopped = false;
  constructor(readonly kind: "audio" | "video") {}
  stop() {
    this.stopped = true;
  }
}

class StubStream {
  private readonly tracks: StubTrack[];
  constructor(tracks: StubTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  addTrack(track: StubTrack) {
    this.tracks.push(track);
  }
}

const CERT = new Uint8Array([1, 2, 3, 4]).buffer;
const FP = `sha-256 ${Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).toUpperCase().padStart(2, "0")).join(":")}`;

class StubPeer {
  static made: StubPeer[] = [];
  static generated = 0;
  static async generateCertificate() {
    StubPeer.generated++;
    return { expires: 0 };
  }
  localDescription: { sdp: string } | null = null;
  remote: { type: string; sdp: string } | null = null;
  connectionState = "new";
  closed = false;
  added: unknown[] = [];
  candidates: unknown[] = [];
  transceivers: { direction: string; receiver: { track: StubTrack; transport: unknown }; sender: { track: StubTrack | null; replaceTrack(track: StubTrack): Promise<void> } }[] = [];
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((event: { track: StubTrack }) => void) | null = null;
  /** How this platform shows the other side's certificate: by the transport, by statistics, or not at all. */
  shows: "transport" | "stats" | "nothing" = "transport";
  sdp = `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:${FP}\r\n`;
  configuration: Record<string, unknown>;
  constructor(configuration: Record<string, unknown>) {
    this.configuration = configuration;
    StubPeer.made.push(this);
  }
  private transceiver(kind: "audio" | "video", direction: string) {
    const made = {
      direction,
      receiver: { track: new StubTrack(kind), transport: this.shows === "transport" ? { getRemoteCertificates: () => [CERT] } : {} },
      sender: {
        track: null as StubTrack | null,
        async replaceTrack(track: StubTrack) {
          made.sender.track = track;
        },
      },
    };
    this.transceivers.push(made);
    return made;
  }
  addTrack(track: StubTrack) {
    this.added.push(track);
    this.transceiver(track.kind, "sendrecv").sender.track = track;
  }
  addTransceiver(kind: "audio" | "video", init: { direction: string }) {
    this.added.push(`transceiver:${kind}:${init.direction}`);
    this.transceiver(kind, init.direction);
  }
  getTransceivers() {
    return this.transceivers;
  }
  getReceivers() {
    return this.transceivers.map((transceiver) => transceiver.receiver);
  }
  async createOffer() {
    return { type: "offer", sdp: this.sdp };
  }
  async createAnswer() {
    return { type: "answer", sdp: this.sdp };
  }
  async setLocalDescription(description: { sdp: string }) {
    this.localDescription = description;
  }
  async setRemoteDescription(description: { type: string; sdp: string }) {
    this.remote = description;
    if (description.type === "offer") {
      this.transceiver("audio", "recvonly");
      this.transceiver("video", "recvonly");
    }
  }
  async addIceCandidate(candidate: { candidate: string }) {
    if (candidate.candidate === "bad") throw new Error("OperationError");
    this.candidates.push(candidate);
  }
  async getStats() {
    const reports = new Map<string, Record<string, unknown>>();
    if (this.shows === "stats") {
      reports.set("T1", { type: "transport", remoteCertificateId: "C1" });
      reports.set("C1", { type: "certificate", fingerprintAlgorithm: "sha-256", fingerprint: "ab:cd" });
    }
    return reports;
  }
  getConfiguration() {
    return this.configuration;
  }
  setConfiguration(configuration: Record<string, unknown>) {
    this.configuration = configuration;
  }
  close() {
    this.closed = true;
  }
}

describe("CL-2: the media layer over RTCPeerConnection", () => {
  const original = (globalThis as { MediaStream?: unknown }).MediaStream;
  beforeEach(() => {
    StubPeer.made = [];
    StubPeer.generated = 0;
    (globalThis as { MediaStream?: unknown }).MediaStream = StubStream;
  });
  afterEach(() => {
    (globalThis as { MediaStream?: unknown }).MediaStream = original;
  });

  function layer(options: { refuse?: boolean } = {}) {
    const attached: unknown[] = [];
    const asked: unknown[] = [];
    const microphone = new StubTrack("audio");
    const timers: (() => void)[] = [];
    const made = webRtcMediaLayer({
      sink: { attach: (stream) => attached.push(stream), detach: () => attached.push("detached") },
      PeerConnection: StubPeer as never,
      getUserMedia: async (constraints) => {
        asked.push(constraints);
        if (options.refuse) throw new Error("NotAllowedError");
        return new StubStream([microphone]) as never;
      },
      setTimer: (callback) => timers.push(callback),
    });
    return { made, attached, asked, microphone, flush: () => timers.splice(0).forEach((run) => run()) };
  }

  async function open(made: CallMediaLayer, relayOnly = false) {
    const candidates: unknown[][] = [];
    const states: string[] = [];
    const session = await made.open({ callId: "c".repeat(32), media: "audio", iceServers: [{ urls: ["stun:s:3478"] }], relayOnly, events: { candidates: (batch) => candidates.push(batch), state: (state) => states.push(state) } });
    return { session, candidates, states, peer: StubPeer.made[StubPeer.made.length - 1]! };
  }

  it("knows where a call cannot be made at all", () => {
    expect(webRtcAvailable({})).toBe(false);
    expect(webRtcAvailable({ RTCPeerConnection: class {} })).toBe(false);
    expect(webRtcAvailable({ RTCPeerConnection: class {}, navigator: { mediaDevices: { getUserMedia: () => undefined } } })).toBe(true);
  });

  it("asks for the microphone first, and makes nothing when the person says no", async () => {
    const refused = layer({ refuse: true });
    await expect(open(refused.made)).rejects.toThrow("NotAllowedError");
    expect(StubPeer.made).toHaveLength(0);
    expect(StubPeer.generated).toBe(0);
    // Sound only: no camera is asked for by a voice call.
    expect(refused.asked).toEqual([{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }]);
  });

  it("makes one connection with a certificate of its own, and takes the relay only when asked to", async () => {
    const l = layer();
    const direct = await open(l.made);
    expect(StubPeer.generated).toBe(1);
    expect(direct.peer.configuration).toMatchObject({ iceServers: [{ urls: ["stun:s:3478"] }], bundlePolicy: "max-bundle", iceTransportPolicy: "all" });
    expect((direct.peer.configuration.certificates as unknown[]).length).toBe(1);
    const relayed = await open(l.made, true);
    expect(relayed.peer.configuration.iceTransportPolicy).toBe("relay");
    expect(StubPeer.generated).toBe(2);
  });

  it("offers the microphone and an empty video line, and states the fingerprint its description presents", async () => {
    const l = layer();
    const { session, peer } = await open(l.made);
    expect(await session.createOffer()).toEqual({ sdp: peer.sdp, fingerprint: FP });
    expect(peer.added).toEqual([l.microphone, "transceiver:video:sendrecv"]);
    await session.acceptAnswer("v=0 answer");
    expect(peer.remote).toEqual({ type: "answer", sdp: "v=0 answer" });
  });

  it("refuses to describe itself when its description does not state exactly one SHA-256 fingerprint", async () => {
    const l = layer();
    const { session, peer } = await open(l.made);
    peer.sdp = "v=0\r\nm=audio 9\r\n";
    await expect(session.createOffer()).rejects.toThrow(/fingerprint/);
  });

  it("answers an offer on the lines it brought, with the microphone on the audio line", async () => {
    const l = layer();
    const { session, peer } = await open(l.made);
    expect(await session.acceptOffer("v=0 offer")).toEqual({ sdp: peer.sdp, fingerprint: FP });
    expect(peer.remote).toEqual({ type: "offer", sdp: "v=0 offer" });
    expect(peer.transceivers.map((transceiver) => [transceiver.receiver.track.kind, transceiver.direction, transceiver.sender.track])).toEqual([
      ["audio", "sendrecv", l.microphone],
      ["video", "sendrecv", null],
    ]);
  });

  it("keeps the other side silent and unattached until it is admitted", async () => {
    const l = layer();
    const { session, peer } = await open(l.made);
    const theirs = new StubTrack("audio");
    peer.ontrack!({ track: theirs });
    expect(theirs.enabled).toBe(false);
    expect(l.attached).toEqual([]);
    session.admit();
    expect(theirs.enabled).toBe(true);
    expect(l.attached).toHaveLength(1);
    expect((l.attached[0] as StubStream).getTracks()).toEqual([theirs]);
    // A track that arrives after is heard at once; admitting twice attaches once.
    const later = new StubTrack("video");
    peer.ontrack!({ track: later });
    expect(later.enabled).toBe(true);
    session.admit();
    expect(l.attached).toHaveLength(1);
  });

  it("reads the certificate the other side presented from the transport, or the statistics, or says it cannot", async () => {
    const l = layer();
    const byTransport = await open(l.made);
    await byTransport.session.acceptOffer("v=0 offer");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", CERT));
    const expected = `sha-256 ${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":")}`;
    expect(await byTransport.session.remoteFingerprint()).toBe(expected);

    const byStats = await open(l.made);
    byStats.peer.shows = "stats";
    await byStats.session.acceptOffer("v=0 offer");
    expect(await byStats.session.remoteFingerprint()).toBe("sha-256 AB:CD");

    const blind = await open(l.made);
    blind.peer.shows = "nothing";
    await blind.session.acceptOffer("v=0 offer");
    expect(await blind.session.remoteFingerprint()).toBeNull();
  });

  it("sends its candidates in batches, takes the other side's one by one, and reports the connection's state", async () => {
    const l = layer();
    const { session, peer, candidates, states } = await open(l.made);
    const candidate = (text: string) => ({ candidate: { toJSON: () => ({ candidate: text, sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "x" }) } });
    peer.onicecandidate!(candidate("candidate:1"));
    peer.onicecandidate!(candidate("candidate:2"));
    peer.onicecandidate!({ candidate: null });
    expect(candidates).toEqual([]);
    l.flush();
    expect(candidates).toEqual([[{ candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 }, { candidate: "candidate:2", sdpMid: "0", sdpMLineIndex: 0 }]]);

    // One candidate the platform refuses does not lose the others.
    await session.addCandidates([{ candidate: "a" }, { candidate: "bad" }, { candidate: "b" }]);
    expect(peer.candidates).toEqual([{ candidate: "a" }, { candidate: "b" }]);

    for (const state of ["connecting", "connected", "disconnected", "failed", "closed"]) {
      peer.connectionState = state;
      peer.onconnectionstatechange!();
    }
    expect(states).toEqual(["connected", "disconnected", "failed"]);
  });

  it("mutes by silencing the microphone's track, renews its servers in place, and on close stops everything", async () => {
    const l = layer();
    const { session, peer } = await open(l.made);
    session.setMicrophone(false);
    expect(l.microphone.enabled).toBe(false);
    session.setMicrophone(true);
    expect(l.microphone.enabled).toBe(true);
    session.setIceServers([{ urls: ["turn:t:3478"], username: "u2", credential: "c2" }]);
    expect(peer.configuration).toMatchObject({ iceServers: [{ urls: ["turn:t:3478"], username: "u2", credential: "c2" }], bundlePolicy: "max-bundle" });

    const theirs = new StubTrack("audio");
    peer.ontrack!({ track: theirs });
    session.admit();
    session.close();
    session.close();
    expect(peer.closed).toBe(true);
    expect(l.microphone.stopped).toBe(true);
    expect(theirs.stopped).toBe(true);
    expect(l.attached[l.attached.length - 1]).toBe("detached");
    expect(peer.ontrack).toBeNull();
    // Nothing is admitted after the end.
    const late: CallMediaSession = session;
    late.admit();
    expect(l.attached.filter((entry) => entry !== "detached")).toHaveLength(1);
  });
});
