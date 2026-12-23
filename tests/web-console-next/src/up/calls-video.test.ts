import { sendCallSignal } from "@web-console-next/lib/up/calls/send";
import { CALL_STRINGS } from "@web-console-next/lib/up/calls/strings";
import { isStoredSignal, type CallPayload, type CallSignal } from "@web-console-next/lib/up/calls/wire";
import { webRtcMediaLayer } from "@web-console-next/lib/up/calls/webrtc";
import { SECURITY_HEADERS } from "@web-console-next/lib/csp";
import { WireError, decodePayload, encodePayload } from "@web-console-next/lib/up/wire";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";
import { hostOf, pause, phaseIs, phone, seenSends, signalsSeen, stopCalls, until, type Phone } from "./calls-harness";

// up-calls CL-3: video. A call can start with video or have it added; the
// camera can be switched; and the camera is allowed to Up itself, with its use in calls said.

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

async function pair(s: FakeUpServer): Promise<{ asha: Phone; ben: Phone; conversationId: string }> {
  const asha = phone(s, await addDevice(s, ASHA));
  const ben = phone(s, await addDevice(s, BEN));
  const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
  return { asha, ben, conversationId };
}

const bothConnected = async (asha: Phone, ben: Phone) => {
  await until(phaseIs(asha, "connected"), "the caller to connect");
  await until(phaseIs(ben, "connected"), "the callee to connect");
};

describe("CL-3 wire: the camera's signal", () => {
  const base = { v: 1 as const, id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z", kind: "call" as const, callId: "fedcba9876543210fedcba9876543210" };

  it("round-trips, is never stored, and is refused when malformed", () => {
    for (const video of [true, false]) {
      const payload: CallPayload = { ...base, signal: { type: "media", video } };
      expect(decodePayload(encodePayload(payload))).toEqual(payload);
      expect(isStoredSignal(payload.signal)).toBe(false);
    }
    expect(() => decodePayload(encodePayload({ ...base, signal: { type: "media", video: "yes" } } as unknown as CallPayload))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, signal: { type: "media" } } as unknown as CallPayload))).toThrow(WireError);
  });

  it("an answer may say whether it comes with video; one that does not say is read as before", () => {
    const fp = `sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`;
    const answer = { type: "answer" as const, sdp: `v=0\r\na=fingerprint:${fp}\r\n`, fingerprint: fp, offerFingerprint: fp };
    expect(decodePayload(encodePayload({ ...base, signal: answer }))).toEqual({ ...base, signal: answer });
    expect(decodePayload(encodePayload({ ...base, signal: { ...answer, video: true } }))).toEqual({ ...base, signal: { ...answer, video: true } });
    expect(() => decodePayload(encodePayload({ ...base, signal: { ...answer, video: 1 } } as unknown as CallPayload))).toThrow(WireError);
  });
});

describe("CL-3: a call with video", () => {
  it("starts with video: the other side sees an incoming video call and answers with its camera on", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "video");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    expect(asha.view()).toMatchObject({ media: "video", localVideo: true, remoteVideo: false });
    expect(ben.view()).toMatchObject({ media: "video", localVideo: false, remoteVideo: true });
    // Ringing opens no camera on the called side.
    expect(ben.media.sessions).toHaveLength(0);

    ben.calls.accept(call.callId);
    await bothConnected(asha, ben);
    expect(asha.view()).toMatchObject({ localVideo: true, remoteVideo: true, verified: "certificate" });
    expect(ben.view()).toMatchObject({ localVideo: true, remoteVideo: true, verified: "certificate" });
    expect(ben.session()!.media).toBe("video");
    // The answer itself said the camera was on: no extra signal was needed.
    expect(signalsSeen(s).filter((type) => type === "media")).toEqual([]);

    asha.calls.hangup(call.callId);
    await until(phaseIs(ben, "ended"), "the hang-up");
    await settle([asha.device, ben.device]);
    for (const who of [asha, ben]) {
      const notice = (await thread(who.device, conversationId)).find((message) => message.kind === "call");
      expect(notice!.call).toMatchObject({ media: "video", outcome: "completed" });
    }
  });

  it("can be answered without video: the caller sees no picture coming, and the callee can add it later", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "video");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    ben.calls.accept(call.callId, { video: false });
    await bothConnected(asha, ben);
    expect(ben.session()!.media).toBe("audio");
    expect(ben.view()).toMatchObject({ localVideo: false, remoteVideo: true });
    expect(asha.view()).toMatchObject({ localVideo: true, remoteVideo: false });

    expect(await ben.calls.setVideo(call.callId, true)).toBe(true);
    await until(() => asha.view()!.remoteVideo === true, "Asha to learn Ben's camera is on");
    expect(ben.view()!.localVideo).toBe(true);
  });

  it("adds video to a voice call, takes it away again, and switches camera, with no new negotiation", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    ben.calls.accept(call.callId);
    await bothConnected(asha, ben);
    expect(asha.view()).toMatchObject({ media: "audio", localVideo: false, remoteVideo: false });
    const descriptions = () => seenSends(s).filter((send) => send.call && (send.call.signal.type === "offer" || send.call.signal.type === "answer")).length;
    const before = descriptions();

    expect(await asha.calls.setVideo(call.callId, true)).toBe(true);
    expect(asha.session()!.camera).toBe(true);
    await until(() => ben.view()!.remoteVideo === true, "Ben to see Asha's camera is on");
    expect(asha.view()).toMatchObject({ localVideo: true, media: "video" });
    expect(ben.view()!.media).toBe("video");

    await asha.calls.switchCamera(call.callId);
    expect(asha.session()!.cameraSwitches).toBe(1);
    // Switching is not offered to a side whose camera is off.
    await ben.calls.switchCamera(call.callId);
    expect(ben.session()!.cameraSwitches).toBe(0);

    expect(await asha.calls.setVideo(call.callId, false)).toBe(false);
    await until(() => ben.view()!.remoteVideo === false, "Ben to see Asha's camera is off");
    expect(asha.session()!.camera).toBe(false);
    // The same connection throughout: the camera's signal is ephemeral, and no description was sent again.
    expect(descriptions()).toBe(before);
    const media = seenSends(s).filter((send) => send.call?.signal.type === "media");
    expect(media.map((send) => (send.call!.signal as Extract<CallSignal, { type: "media" }>).video)).toEqual([true, false]);
    expect(media.every((send) => send.ephemeral)).toBe(true);
    expect(asha.view()!.phase).toBe("connected");

    // The call had video at some point: that is what its notice says.
    ben.calls.hangup(call.callId);
    await until(phaseIs(asha, "ended"), "the hang-up");
    await settle([asha.device]);
    expect((await thread(asha.device, conversationId)).find((message) => message.kind === "call")!.call!.media).toBe("video");
  });

  it("a video call whose camera cannot be opened is placed as a voice call; a camera refused mid-call leaves the call as it was", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    asha.media.refuseCamera = true;
    const call = await asha.calls.start(conversationId, "video");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    expect(asha.view()).toMatchObject({ media: "audio", localVideo: false });
    expect(ben.view()).toMatchObject({ media: "audio", remoteVideo: false });
    ben.calls.accept(call.callId);
    await bothConnected(asha, ben);
    expect(await asha.calls.setVideo(call.callId, true)).toBe(false);
    expect(asha.view()).toMatchObject({ localVideo: false, phase: "connected" });
    expect(signalsSeen(s).filter((type) => type === "media")).toEqual([]);
    expect(CALL_STRINGS.noCamera).toContain("camera");
  });

  it("only the device in the call can say its camera is on", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    const other = await addDevice(s, BEN, { sameIdentityAs: ben.device }); // not in the call: speaks by hand
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    ben.calls.accept(call.callId);
    await bothConnected(asha, ben);
    await sendCallSignal(hostOf(other), conversationId, call.callId, { type: "media", video: true });
    await settle([asha.device, other]);
    await pause(40);
    expect(asha.view()!.remoteVideo).toBe(false);
  });
});

// -- the camera in the media layer, against a stand-in for the platform --------------------------

class StubTrack {
  enabled = true;
  stopped = false;
  constructor(readonly kind: "audio" | "video", readonly label = "") {}
  stop() {
    this.stopped = true;
  }
}

class StubStream {
  private tracks: StubTrack[];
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
  removeTrack(track: StubTrack) {
    this.tracks = this.tracks.filter((candidate) => candidate !== track);
  }
}

const FP = `sha-256 ${Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).toUpperCase().padStart(2, "0")).join(":")}`;

class StubPeer {
  static last: StubPeer;
  static async generateCertificate() {
    return {};
  }
  localDescription: { sdp: string } | null = null;
  connectionState = "new";
  negotiations = 0;
  transceivers: { direction: string; receiver: { track: StubTrack }; sender: { track: StubTrack | null; replaceTrack(track: StubTrack | null): Promise<void> } }[] = [];
  onicecandidate = null;
  onconnectionstatechange = null;
  ontrack = null;
  constructor() {
    StubPeer.last = this;
  }
  private transceiver(kind: "audio" | "video", direction: string) {
    const made = {
      direction,
      receiver: { track: new StubTrack(kind) },
      sender: {
        track: null as StubTrack | null,
        async replaceTrack(track: StubTrack | null) {
          made.sender.track = track;
        },
      },
    };
    this.transceivers.push(made);
    return made;
  }
  addTrack(track: StubTrack) {
    this.transceiver(track.kind, "sendrecv").sender.track = track;
  }
  addTransceiver(kind: "audio" | "video", init: { direction: string }) {
    return this.transceiver(kind, init.direction);
  }
  getTransceivers() {
    return this.transceivers;
  }
  getReceivers() {
    return [];
  }
  async createOffer() {
    this.negotiations++;
    return { type: "offer", sdp: `v=0\r\na=fingerprint:${FP}\r\n` };
  }
  async createAnswer() {
    this.negotiations++;
    return { type: "answer", sdp: `v=0\r\na=fingerprint:${FP}\r\n` };
  }
  async setLocalDescription(description: { sdp: string }) {
    this.localDescription = description;
  }
  async setRemoteDescription(description: { type: string }) {
    if (description.type === "offer") {
      this.transceiver("audio", "recvonly");
      this.transceiver("video", "recvonly");
    }
  }
  close() {}
}

describe("CL-3: the camera in the media layer", () => {
  const original = (globalThis as { MediaStream?: unknown }).MediaStream;
  beforeEach(() => {
    (globalThis as { MediaStream?: unknown }).MediaStream = StubStream;
  });
  afterEach(() => {
    (globalThis as { MediaStream?: unknown }).MediaStream = original;
  });

  function layer(options: { noCamera?: boolean } = {}) {
    const asked: MediaStreamConstraints[] = [];
    const shown: { stream: StubStream | null; facing: string }[] = [];
    let cameras = 0;
    const made = webRtcMediaLayer({
      sink: { attach: () => undefined, detach: () => undefined, local: (stream, facing) => shown.push({ stream: stream as never, facing }) },
      PeerConnection: StubPeer as never,
      getUserMedia: async (constraints) => {
        asked.push(constraints);
        const tracks: StubTrack[] = [];
        if (constraints.audio) tracks.push(new StubTrack("audio"));
        if (constraints.video) {
          if (options.noCamera) throw new Error("NotFoundError");
          const facing = ((constraints.video as { facingMode: { ideal: string } }).facingMode.ideal);
          tracks.push(new StubTrack("video", `${facing}-${++cameras}`));
        }
        return new StubStream(tracks) as never;
      },
    });
    const open = (media: "audio" | "video") => made.open({ callId: "c".repeat(32), media, iceServers: [], relayOnly: false, events: { candidates: () => undefined, state: () => undefined } });
    return { open, asked, shown };
  }

  const videoLine = () => StubPeer.last.transceivers.find((transceiver) => transceiver.receiver.track.kind === "video")!;

  it("a video call opens the front camera with the microphone and sends its picture on the video line from the start", async () => {
    const l = layer();
    const session = await l.open("video");
    expect(l.asked).toHaveLength(1);
    expect(l.asked[0]!.video).toMatchObject({ facingMode: { ideal: "user" } });
    expect(session.camera()).toBe(true);
    await session.createOffer();
    expect(videoLine().sender.track!.label).toBe("user-1");
    expect(l.shown[l.shown.length - 1]).toMatchObject({ facing: "user" });
    expect(l.shown[l.shown.length - 1]!.stream!.getVideoTracks()).toHaveLength(1);
  });

  it("a video call with no camera becomes a voice call instead of failing", async () => {
    const l = layer({ noCamera: true });
    const session = await l.open("video");
    expect(session.camera()).toBe(false);
    expect(l.asked.map((constraints) => Boolean(constraints.video))).toEqual([true, false]);
    await expect(session.setCamera(true)).rejects.toThrow("NotFoundError");
    expect(session.camera()).toBe(false);
  });

  it("a voice call asks for no camera until it is turned on; on, off and the other camera replace one track and negotiate nothing", async () => {
    const l = layer();
    const session = await l.open("audio");
    expect(l.asked).toEqual([expect.objectContaining({ video: false })]);
    await session.acceptOffer("v=0 offer");
    const negotiated = StubPeer.last.negotiations;
    expect(videoLine().sender.track).toBeNull();
    expect(session.camera()).toBe(false);

    await session.setCamera(true);
    const front = videoLine().sender.track!;
    expect(front.label).toBe("user-1");
    expect(session.camera()).toBe(true);
    expect(l.shown[l.shown.length - 1]).toMatchObject({ facing: "user" });

    await session.switchCamera();
    const back = videoLine().sender.track!;
    expect(back.label).toBe("environment-2");
    expect(front.stopped).toBe(true);
    expect(l.shown[l.shown.length - 1]).toMatchObject({ facing: "environment" });
    await session.switchCamera();
    expect(videoLine().sender.track!.label).toBe("user-3");

    const last = videoLine().sender.track!;
    await session.setCamera(false);
    expect(videoLine().sender.track).toBeNull();
    expect(last.stopped).toBe(true);
    expect(l.shown[l.shown.length - 1]).toEqual({ stream: null, facing: "user" });
    // Off: switching does nothing, and turning it off again is not an error.
    await session.switchCamera();
    await session.setCamera(false);
    expect(videoLine().sender.track).toBeNull();
    expect(StubPeer.last.negotiations).toBe(negotiated);

    await session.setCamera(true);
    const again = videoLine().sender.track!;
    session.close();
    expect(again.stopped).toBe(true);
    expect(l.shown[l.shown.length - 1]!.stream).toBeNull();
  });
});

describe("CL-3: the camera is allowed to Up itself, and the apps say it is used in calls", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const read = (path: string) => readFileSync(resolve(root, path), "utf8");

  it("the web's Permissions-Policy allows the camera and the microphone to this origin only, and nothing to anyone else", () => {
    const directives = SECURITY_HEADERS["Permissions-Policy"]!.split(",").map((directive) => directive.trim());
    expect(directives).toContain("camera=(self)");
    expect(directives).toContain("microphone=(self)");
    // Whatever else the policy names (other tasks own those lines), nothing is allowed to anyone but Up itself.
    for (const directive of directives) expect(directive).toMatch(/^[a-z-]+=\((self)?\)$/);
  });

  it("of the media code, only the calls' layer opens a live camera (attachments use the system's picker)", () => {
    const sources = ["apps/web-console-next/src/lib/up/attachments.ts", "apps/web-console-next/src/components/up/attachments.tsx", "apps/web-console-next/src/lib/up/calls/webrtc.ts"];
    const asksVideo = sources.filter((path) => /getUserMedia\(\{[^}]*video: (?!false)/.test(read(path)));
    expect(asksVideo).toEqual(["apps/web-console-next/src/lib/up/calls/webrtc.ts"]);
  });

  it("the native apps declare the camera and the microphone, and say what for", () => {
    const manifest = read("apps/mobile/android/app/src/main/AndroidManifest.xml");
    for (const permission of ["CAMERA", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS"]) expect(manifest).toContain(`android.permission.${permission}"`);
    // A phone without a camera can still install Up.
    expect(manifest).toMatch(/android\.hardware\.camera" android:required="false"/);
    const plist = read("apps/mobile/ios/App/App/Info.plist");
    expect(plist).toMatch(/<key>NSCameraUsageDescription<\/key>\s*<string>[^<]*call[^<]*<\/string>/);
    expect(plist).toMatch(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]*call[^<]*<\/string>/);
  });
});
