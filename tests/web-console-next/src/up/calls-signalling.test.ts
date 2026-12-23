import { CallError, RING_LIMIT } from "@web-console-next/lib/up/calls/call-manager";
import { isFingerprint, localFingerprint, normalizeFingerprint, sdpFingerprints, sdpMatchesFingerprint } from "@web-console-next/lib/up/calls/fingerprint";
import { RelaySource } from "@web-console-next/lib/up/calls/relay";
import { sendCallSignal } from "@web-console-next/lib/up/calls/send";
import { MAX_SDP_LENGTH, isStoredSignal, type CallPayload, type CallSignal } from "@web-console-next/lib/up/calls/wire";
import { WireError, decodePayload, encodePayload, newMessageId } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, connect, settle, stopAll, thread } from "./chat-harness";
import { QUICK, STEADY, hostOf, pause, phaseIs, phone, seenSends, signalsSeen, stopCalls, until, type Phone } from "./calls-harness";

// up-calls CL-1: the call signalling, end to end between devices, with a
// media layer that has no media. Design: specs/epics/up-calls/design.md.

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopCalls();
  stopAll();
});

const FP_A = `sha-256 ${Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase().padStart(2, "0")).join(":")}`;
const FP_B = `sha-256 ${Array.from({ length: 32 }, (_, i) => (i + 96).toString(16).toUpperCase().padStart(2, "0")).join(":")}`;
const sdpWith = (...fingerprints: string[]) => ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "m=audio 9 UDP/TLS/RTP/SAVPF 111", ...fingerprints.map((f) => `a=fingerprint:${f}`), ""].join("\r\n");

describe("CL-1 wire: the call payload", () => {
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    kind: "call" as const,
    callId: "fedcba9876543210fedcba9876543210",
  };
  const signals: CallSignal[] = [
    { type: "offer", media: "audio", sdp: sdpWith(FP_A), fingerprint: FP_A },
    { type: "offer", media: "video", sdp: sdpWith(FP_A), fingerprint: FP_A },
    { type: "answer", sdp: sdpWith(FP_B), fingerprint: FP_B, offerFingerprint: FP_A },
    { type: "hangup", reason: "declined" },
    { type: "hangup", reason: "ended", device: 3 },
    { type: "ringing" },
    { type: "candidates", candidates: [{ candidate: "candidate:1 1 udp 1 192.0.2.1 9 typ host", sdpMid: "0", sdpMLineIndex: 0 }, { candidate: "" }] },
  ];

  it.each(signals.map((signal) => [signal.type, signal] as const))("round-trips %s, padded like every other payload", (_type, signal) => {
    const payload: CallPayload = { ...base, signal };
    const bytes = encodePayload(payload);
    expect(bytes.length % 64).toBe(0);
    expect(decodePayload(bytes)).toEqual(payload);
  });

  it("stores what must outlive the moment and nothing else", () => {
    expect(signals.filter(isStoredSignal).map((signal) => signal.type)).toEqual(["offer", "offer", "answer", "hangup", "hangup"]);
  });

  it("refuses a malformed signal rather than acting on it", () => {
    const bad = (signal: unknown, patch: Record<string, unknown> = {}) => () => decodePayload(encodePayload({ ...base, ...patch, signal } as CallPayload));
    expect(bad(signals[0], { callId: "nope" })).toThrow(WireError);
    expect(bad(null)).toThrow(WireError);
    expect(bad({ type: "offer", media: "smell", sdp: sdpWith(FP_A), fingerprint: FP_A })).toThrow(WireError);
    expect(bad({ type: "offer", media: "audio", sdp: "not a description", fingerprint: FP_A })).toThrow(WireError);
    expect(bad({ type: "offer", media: "audio", sdp: `v=0${"x".repeat(MAX_SDP_LENGTH)}`, fingerprint: FP_A })).toThrow(WireError);
    expect(bad({ type: "offer", media: "audio", sdp: sdpWith(FP_A), fingerprint: "sha-1 AA:BB" })).toThrow(WireError);
    expect(bad({ type: "offer", media: "audio", sdp: sdpWith(FP_A), fingerprint: FP_A.toLowerCase() })).toThrow(WireError);
    expect(bad({ type: "answer", sdp: sdpWith(FP_B), fingerprint: FP_B })).toThrow(WireError);
    expect(bad({ type: "hangup", reason: 7 })).toThrow(WireError);
    expect(bad({ type: "hangup", reason: "ended", device: 0 })).toThrow(WireError);
    expect(bad({ type: "candidates", candidates: [] })).toThrow(WireError);
    expect(bad({ type: "candidates", candidates: Array.from({ length: 33 }, () => ({ candidate: "c" })) })).toThrow(WireError);
    expect(bad({ type: "candidates", candidates: [{ candidate: 5 }] })).toThrow(WireError);
    expect(bad({ type: "candidates", candidates: [{ candidate: "c".repeat(1025) }] })).toThrow(WireError);
  });

  it("reads a signal a newer client added as an unknown kind, and a new hang-up reason as a hang-up", () => {
    const { kind: _kind, callId: _callId, ...plain } = base;
    void _kind;
    void _callId;
    expect(decodePayload(encodePayload({ ...base, signal: { type: "hologram" } } as unknown as CallPayload))).toEqual({ ...plain, kind: "unknown", sentKind: "call" });
    expect(decodePayload(encodePayload({ ...base, signal: { type: "hangup", reason: "abducted" } } as unknown as CallPayload))).toEqual({
      ...base,
      signal: { type: "hangup", reason: "ended" },
    });
  });
});

describe("CL-1: the fingerprint a description must present", () => {
  it("reads every fingerprint line, whatever the case", () => {
    const sdp = "v=0\r\na=fingerprint:SHA-256 aa:bb\r\nm=audio 9\r\na=fingerprint:sha-256 CC:DD\r\n";
    expect(sdpFingerprints(sdp)).toEqual(["sha-256 AA:BB", "sha-256 CC:DD"]);
    expect(normalizeFingerprint(" SHA-256", "ab:cd ")).toBe("sha-256 AB:CD");
  });

  it("accepts a description only when it presents exactly the stated certificate", () => {
    expect(isFingerprint(FP_A)).toBe(true);
    expect(sdpMatchesFingerprint(sdpWith(FP_A), FP_A)).toBe(true);
    expect(sdpMatchesFingerprint(sdpWith(FP_A, FP_A), FP_A)).toBe(true);
    // None at all, another one, one of each, a weaker hash, a malformed statement.
    expect(sdpMatchesFingerprint(sdpWith(), FP_A)).toBe(false);
    expect(sdpMatchesFingerprint(sdpWith(FP_B), FP_A)).toBe(false);
    expect(sdpMatchesFingerprint(sdpWith(FP_A, FP_B), FP_A)).toBe(false);
    expect(sdpMatchesFingerprint(sdpWith(FP_A, "sha-1 AA:BB:CC"), FP_A)).toBe(false);
    expect(sdpMatchesFingerprint(sdpWith(FP_A), "sha-256 AA")).toBe(false);
  });

  it("names a local description's one fingerprint, or none", () => {
    expect(localFingerprint(sdpWith(FP_A, FP_A))).toBe(FP_A);
    expect(localFingerprint(sdpWith(FP_A, FP_B))).toBeNull();
    expect(localFingerprint(sdpWith())).toBeNull();
    expect(localFingerprint(sdpWith("sha-1 AA:BB"))).toBeNull();
  });
});

describe("CL-1: where the media may go (RelaySource)", () => {
  function source(answers: (() => unknown)[]) {
    let now = 1_000_000;
    let asked = 0;
    const relay = new RelaySource({
      now: () => now,
      fetch: async () => {
        const answer = answers[Math.min(asked++, answers.length - 1)]!();
        return answer as never;
      },
    });
    return { relay, asked: () => asked, advance: (ms: number) => (now += ms), now: () => now };
  }
  const iso = (ms: number) => new Date(ms).toISOString();

  it("keeps a relay credential for half its life, then asks again", async () => {
    const s = source([() => ({ relay: "ok", iceServers: [{ urls: ["turn:t:3478"], username: "u", credential: "c" }], expiresAt: iso(s.now() + 7_200_000), serverTime: iso(s.now()) })]);
    const first = await s.relay.get();
    expect(first.relay).toBe("ok");
    expect(first.expiresAt).toBe(s.now() + 7_200_000);
    s.advance(3_599_000);
    await s.relay.get();
    expect(s.asked()).toBe(1);
    s.advance(2_000);
    await s.relay.get();
    expect(s.asked()).toBe(2);
  });

  it("learns the server's clock, so a device with a wrong clock still tells old from new", async () => {
    const s = source([() => ({ relay: "not_configured", iceServers: [], expiresAt: null, serverTime: iso(s.now() + 90_000) })]);
    expect(s.relay.clockKnown).toBe(false);
    expect(s.relay.serverNow()).toBe(s.now());
    await s.relay.get();
    expect(s.relay.clockKnown).toBe(true);
    expect(s.relay.serverNow()).toBe(s.now() + 90_000);
  });

  it("answers \"unknown\" with no servers when the route cannot be reached, and asks again soon", async () => {
    const s = source([
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => ({ relay: "not_configured", iceServers: [{ urls: ["stun:s:3478"] }], expiresAt: null, serverTime: iso(s.now()) }),
    ]);
    expect(await s.relay.get()).toEqual({ relay: "unknown", iceServers: [], expiresAt: null });
    s.advance(16_000);
    expect((await s.relay.get()).relay).toBe("not_configured");
    // "No relay" is kept for a few minutes, not for good.
    s.advance(60_000);
    await s.relay.get();
    expect(s.asked()).toBe(2);
    s.advance(5 * 60_000);
    await s.relay.get();
    expect(s.asked()).toBe(3);
  });

  it("asks once when two calls ask together", async () => {
    const s = source([() => ({ relay: "not_configured", iceServers: [], expiresAt: null, serverTime: iso(s.now()) })]);
    await Promise.all([s.relay.get(), s.relay.get()]);
    expect(s.asked()).toBe(1);
  });
});

/** Asha and Ben, one device each, in a direct chat, with calls. */
async function pair(s: FakeUpServer, timings: Partial<typeof STEADY> = {}): Promise<{ asha: Phone; ben: Phone; conversationId: string }> {
  const asha = phone(s, await addDevice(s, ASHA), timings);
  const ben = phone(s, await addDevice(s, BEN), timings);
  const conversation = await asha.device.messenger.openDirect(BEN);
  return { asha, ben, conversationId: conversation.id };
}

async function connected(caller: Phone, callee: Phone, conversationId: string): Promise<string> {
  const call = await caller.calls.start(conversationId, "audio");
  await until(phaseIs(callee, "incoming"), "the call to ring");
  callee.calls.accept(call.callId);
  await until(phaseIs(caller, "connected"), "the caller to connect");
  await until(phaseIs(callee, "connected"), "the callee to connect");
  return call.callId;
}

describe("CL-1: a call between two devices", () => {
  it("rings, is answered, connects only after the fingerprints are checked, and is hung up", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "audio");
    expect(call).toMatchObject({ direction: "outgoing", phase: "outgoing", peerUserId: BEN, media: "audio", ringing: false });

    await until(phaseIs(ben, "incoming"), "Ben's device to ring");
    expect(ben.view()).toMatchObject({ callId: call.callId, direction: "incoming", peerUserId: ASHA, media: "audio" });
    await until(() => asha.view()?.ringing === true, "Asha to hear it is ringing");
    // Nothing is opened on the called side until the person answers: no microphone, no connection.
    expect(ben.media.sessions).toHaveLength(0);

    ben.calls.accept(call.callId);
    await until(phaseIs(asha, "connected"), "Asha to connect");
    await until(phaseIs(ben, "connected"), "Ben to connect");
    for (const who of [asha, ben]) {
      expect(who.view()).toMatchObject({ verified: "certificate", relay: "not_configured" });
      expect(who.session()!.admitted).toBe(true);
      // Up to the moment of "connected", the other side could not be heard.
      for (const view of who.views) if (view.phase !== "connected" && view.phase !== "ended") expect(view.admitted).toBe(false);
      // Each side held the other to the certificate named inside the encrypted session.
      expect(who.session()!.presented).toBe((who === asha ? ben : asha).session()!.certificate);
      expect(who.session()!.iceServers).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
      expect(who.session()!.candidatesTaken).toBeGreaterThan(0);
    }

    await pause(30);
    asha.calls.hangup(call.callId);
    await until(phaseIs(ben, "ended"), "Ben to hear the hang-up");
    expect(asha.view()).toMatchObject({ phase: "ended", end: "ended" });
    expect(ben.view()).toMatchObject({ phase: "ended", end: "ended" });
    expect(asha.session()!.closed && ben.session()!.closed).toBe(true);
    expect(asha.calls.current()).toBeNull();
    expect(asha.logs).toEqual([expect.objectContaining({ callId: call.callId, direction: "outgoing", outcome: "completed", elsewhere: false, media: "audio", peerUserId: BEN })]);
    expect(ben.logs).toEqual([expect.objectContaining({ callId: call.callId, direction: "incoming", outcome: "completed", elsewhere: false, peerUserId: ASHA })]);
    expect(asha.logs[0]!.durationSeconds).toBeGreaterThanOrEqual(0);

    // Offer, answer and hang-up wait in a mailbox; ringing and candidates are offered to open sockets only.
    const sends = seenSends(s).filter((send) => send.call);
    expect(sends.length).toBeGreaterThanOrEqual(6);
    for (const send of sends) expect(send.ephemeral).toBe(!isStoredSignal(send.call!.signal));
    expect(signalsSeen(s, ASHA).filter((type) => type !== "candidates")).toEqual(["offer", "hangup:ended"]);
    expect(signalsSeen(s, BEN).filter((type) => type !== "candidates")).toEqual(["ringing", "answer"]);
    // A call leaves no message in either thread and nothing to acknowledge twice.
    await settle([asha.device, ben.device]);
    expect((await thread(ben.device, conversationId)).filter((message) => message.kind === "text")).toHaveLength(0);
  });

  it("tells the server one thing beyond who sends to whom, that the first send starts a call: no fingerprint, description or candidate outside the ciphertext", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const callId = await connected(asha, ben, conversationId);
    asha.calls.hangup(callId);
    await until(phaseIs(ben, "ended"), "the hang-up");
    for (const send of s.sends) {
      const outside = JSON.stringify({ ...send.body, envelopes: send.body.envelopes.map((envelope) => ({ ...envelope, ciphertext: "" })) });
      for (const secret of [callId, "fingerprint", "sha-256", "candidate", "sdp", "offer", "answer", "hangup"]) expect(outside).not.toContain(secret);
      expect(Object.keys(send.body).sort().filter((key) => key !== "ephemeral" && key !== "call")).toEqual(["envelopes", "senderDeviceId"]);
    }
    // CL-4: the send that carries the offer says so (`call: true`), so the server can ring a phone whose
    // app is closed. That one boolean, on that one send, is all the server is told about the call.
    const told = s.sends.filter((send) => "call" in send.body);
    expect(told.map((send) => [send.userId, (send.body as { call?: unknown }).call])).toEqual([[ASHA, true]]);
    expect(JSON.stringify(s.sends.map((send) => ({ ...send.body, envelopes: [] }))).match(/call/g)).toHaveLength(1);
    // The relay route was asked by each side once, and told nothing: no body, no conversation, no callee.
    expect(s.relayRequests.sort()).toEqual([ASHA, BEN].sort());
  });

  it("is declined: the caller is told, and nothing was opened on the side that declined", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "video");
    await until(phaseIs(ben, "incoming"), "ringing");
    expect(ben.view()!.media).toBe("video");
    ben.calls.decline(call.callId);
    await until(phaseIs(asha, "ended"), "Asha to hear the decline");
    expect(asha.view()!.end).toBe("declined");
    expect(ben.view()!.end).toBe("declined");
    expect(ben.media.sessions).toHaveLength(0);
    expect(asha.session()!.closed).toBe(true);
    expect(asha.logs.map((entry) => entry.outcome)).toEqual(["declined"]);
    expect(ben.logs.map((entry) => `${entry.direction}:${entry.outcome}:${entry.media}`)).toEqual(["incoming:declined:video"]);
  });

  it("is cancelled by the caller: the called device stops ringing and records a missed call", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    asha.calls.hangup(call.callId);
    await until(phaseIs(ben, "ended"), "Ben to stop ringing");
    expect(asha.view()!.end).toBe("cancelled");
    expect(ben.view()!.end).toBe("missed");
    expect(asha.logs.map((entry) => entry.outcome)).toEqual(["cancelled"]);
    expect(ben.logs.map((entry) => entry.outcome)).toEqual(["missed"]);
    expect(signalsSeen(s, ASHA)).toEqual(["offer", "hangup:cancelled"]);
  });

  it("rings out: the caller gives up after the ring time and says so; the called device records a missed call", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s, QUICK);
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the ring time to pass");
    expect(asha.view()!.end).toBe("no-answer");
    await until(() => ben.logs.length === 1, "Ben's device to record it");
    expect(ben.calls.current()).toBeNull();
    expect(ben.views.every((view) => view.phase === "incoming" || view.end === "missed")).toBe(true);
    expect(signalsSeen(s, ASHA)).toEqual(["offer", "hangup:timeout"]);
    expect(asha.logs.map((entry) => entry.outcome)).toEqual(["no-answer"]);
    expect(ben.logs.map((entry) => entry.outcome)).toEqual(["missed"]);
  });

  it("stops ringing by itself when the caller vanishes without a word", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s, { ringMs: 1_500, ringGraceMs: 100 });
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    asha.calls.stop();
    await until(phaseIs(ben, "ended"), "Ben's own ring time", 6_000);
    expect(ben.view()!.end).toBe("missed");
    expect(ben.logs.map((entry) => entry.outcome)).toEqual(["missed"]);
    expect(signalsSeen(s, ASHA)).toEqual(["offer"]);
  });

  it("refuses to play anything when the certificate presented is not the one named in the encrypted session", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    // Someone between the two presents their own certificate to Ben in Asha's place.
    asha.media.presentAs = FP_B;
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    ben.calls.accept(call.callId);
    await until(phaseIs(ben, "ended"), "Ben to refuse the connection");
    expect(ben.view()).toMatchObject({ end: "unverified", verified: null, connectedAt: null });
    expect(ben.session()!.admitted).toBe(false);
    expect(ben.session()!.closed).toBe(true);
    expect(ben.views.some((view) => view.phase === "connected")).toBe(false);
    await until(phaseIs(asha, "ended"), "Asha to be told");
    expect(ben.logs.map((entry) => entry.outcome)).toEqual(["failed"]);
  });

  it("accepts the platform's own check where the presented certificate cannot be read, and says which check it was", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    ben.media.blind = true;
    await connected(asha, ben, conversationId);
    expect(ben.view()!.verified).toBe("description");
    expect(asha.view()!.verified).toBe("certificate");
  });

  it("never rings for an offer whose description does not present the stated fingerprint", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const callId = newMessageId();
    await sendCallSignal(hostOf(asha.device), conversationId, callId, { type: "offer", media: "audio", sdp: sdpWith(FP_B), fingerprint: FP_A });
    await until(() => signalsSeen(s, BEN).includes("hangup:failed"), "Ben's device to refuse it");
    expect(ben.views).toHaveLength(0);
    expect(ben.media.sessions).toHaveLength(0);
  });

  it("a blocked person's call never rings, leaves no notice, and is answered with nothing (SF-1)", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    await ben.device.messenger.setPersonBlocked(ASHA, true);
    const before = signalsSeen(s, BEN).length;
    const call = await asha.calls.start(conversationId, "audio");
    await until(() => signalsSeen(s, ASHA).includes("offer"), "the offer");
    await settle([ben.device]);
    expect(ben.views).toHaveLength(0);
    expect(ben.media.sessions).toHaveLength(0);
    expect(ben.logs).toHaveLength(0);
    // Nothing goes back: no ringing, no busy, no decline. To Asha it is a call nobody picked up.
    expect(signalsSeen(s, BEN).length).toBe(before);
    expect(asha.calls.current()?.callId).toBe(call.callId);
    expect(asha.calls.current()?.phase).toBe("outgoing");

    // Unblocked, the next call rings.
    await ben.device.messenger.setPersonBlocked(ASHA, false);
    asha.calls.hangup(call.callId);
    await settle([asha.device, ben.device]);
    await asha.calls.start(conversationId, "audio");
    await until(() => ben.views.some((view) => view.phase === "incoming"), "Ben's device to ring");
  });

  it("ends the call when an answer names another offer, or another certificate than its description presents", async () => {
    for (const forge of ["offerFingerprint", "sdp"] as const) {
      const s = server();
      const asha = phone(s, await addDevice(s, ASHA));
      const ben = await addDevice(s, BEN); // answers by hand
      const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
      const call = await asha.calls.start(conversationId, "audio");
      await until(() => signalsSeen(s, ASHA).includes("offer"), "the offer");
      await settle([ben]);
      const mine = asha.session()!.certificate;
      await sendCallSignal(hostOf(ben), conversationId, call.callId, {
        type: "answer",
        sdp: sdpWith(forge === "sdp" ? FP_A : FP_B),
        fingerprint: FP_B,
        offerFingerprint: forge === "offerFingerprint" ? FP_A : mine,
      });
      await until(phaseIs(asha, "ended"), "Asha to refuse the answer");
      expect(asha.view()!.end).toBe("unverified");
      expect(asha.session()!.remoteSdp).toBeNull();
      expect(asha.session()!.admitted).toBe(false);
      expect(signalsSeen(s, ASHA)).toEqual(["offer", "hangup:failed"]);
      stopCalls();
      stopAll();
    }
  });

  it("says so when the microphone is refused, on either side", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    asha.media.refuse = true;
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the call to end");
    expect(asha.view()!.end).toBe("no-media");
    // Nothing was sent: Ben never knew.
    expect(signalsSeen(s)).toEqual([]);
    expect(ben.views).toHaveLength(0);

    asha.media.refuse = false;
    ben.media.refuse = true;
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "ringing");
    ben.calls.accept(call.callId);
    await until(phaseIs(ben, "ended"), "Ben's side to give up");
    expect(ben.view()!.end).toBe("no-media");
    await until(phaseIs(asha, "ended"), "Asha to be told");
    expect(asha.view()!.end).toBe("failed");
  });

  it("gives a connected call a moment to find its way back, then ends it on both sides", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s, { reconnectMs: 600 });
    await connected(asha, ben, conversationId);
    asha.session()!.lose("disconnected");
    asha.session()!.lose("connected");
    await pause(900);
    expect(asha.view()!.phase).toBe("connected");

    asha.session()!.lose("disconnected");
    await until(phaseIs(asha, "ended"), "the call to be given up");
    expect(asha.view()).toMatchObject({ end: "failed", relay: "not_configured" });
    await until(phaseIs(ben, "ended"), "Ben to be told");
    expect(signalsSeen(s, ASHA).at(-1)).toBe("hangup:failed");
  });

  it("gives up when the media never connects after an answer, and says whether a relay was there", async () => {
    const s = server();
    s.relay = "ok";
    const asha = phone(s, await addDevice(s, ASHA), { connectMs: 500 });
    const ben = await addDevice(s, BEN); // answers, then sends no candidates: no path
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const call = await asha.calls.start(conversationId, "audio");
    await until(() => signalsSeen(s, ASHA).includes("offer"), "the offer");
    await settle([ben]);
    await sendCallSignal(hostOf(ben), conversationId, call.callId, { type: "answer", sdp: sdpWith(FP_B), fingerprint: FP_B, offerFingerprint: asha.session()!.certificate });
    await until(phaseIs(asha, "connecting"), "the answer");
    // The relay's credential went to the media layer and nowhere else.
    expect(asha.session()!.iceServers[1]).toMatchObject({ urls: ["turn:turn.cloudflare.com:3478?transport=udp"], credential: "fake-credential" });
    await until(phaseIs(asha, "ended"), "the connect time to pass");
    expect(asha.view()).toMatchObject({ end: "failed", relay: "ok" });
    expect(signalsSeen(s, ASHA).at(-1)).toBe("hangup:failed");
  });

  it("answers busy to a second caller and carries on", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const chiara = phone(s, await addDevice(s, CHIARA));
    const callId = await connected(asha, ben, conversationId);
    const other = (await chiara.device.messenger.openDirect(BEN)).id;
    await chiara.calls.start(other, "audio");
    await until(phaseIs(chiara, "ended"), "Chiara to hear busy");
    expect(chiara.view()!.end).toBe("busy");
    expect(chiara.logs.map((entry) => entry.outcome)).toEqual(["busy"]);
    // Ben's call with Asha was not touched; the call he could not take is recorded as missed.
    expect(ben.calls.current()).toMatchObject({ callId, phase: "connected" });
    expect(ben.logs).toEqual([expect.objectContaining({ peerUserId: CHIARA, outcome: "missed", direction: "incoming" })]);
    await expect(ben.calls.start(conversationId, "audio")).rejects.toMatchObject({ code: "busy" });
  });

  it("when both call each other at once, one call stands and connects, and nobody has a missed call", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    await settle([asha.device, ben.device]);
    await ben.device.messenger.syncConversations();
    const [fromAsha, fromBen] = await Promise.all([asha.calls.start(conversationId, "audio"), ben.calls.start(conversationId, "audio")]);
    await until(phaseIs(asha, "connected"), "Asha to connect");
    await until(phaseIs(ben, "connected"), "Ben to connect");
    const winner = fromAsha.callId < fromBen.callId ? fromAsha.callId : fromBen.callId;
    expect(asha.calls.current()!.callId).toBe(winner);
    expect(ben.calls.current()!.callId).toBe(winner);
    const [caller, other] = winner === fromAsha.callId ? [asha, ben] : [ben, asha];
    expect(caller.calls.current()!.direction).toBe("outgoing");
    expect(other.calls.current()!.direction).toBe("incoming");
    // The call that gave way ended as "glare" and left no notice.
    expect(other.views.find((view) => view.phase === "ended")).toMatchObject({ end: "glare" });
    expect([...asha.logs, ...ben.logs]).toEqual([]);
    expect(signalsSeen(s).filter((type) => type.startsWith("hangup"))).toEqual(["hangup:glare"]);
  });

  it("will not call from a chat whose security code change the member has not looked at, a group, or a call already running", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const group = await asha.device.messenger.createGroup({ name: "Harbour", memberIds: [BEN, CHIARA] });
    await expect(asha.calls.start(group.id, "audio")).rejects.toBeInstanceOf(CallError);
    await expect(asha.calls.start("cnv_00000000000000000000000000000000", "audio")).rejects.toMatchObject({ code: "unavailable" });

    await asha.device.store.commit({ contacts: [{ userId: BEN, identityKey: "AAAA", verified: true, change: { previousKey: "BBBB", at: new Date().toISOString(), wasVerified: true } }] });
    await expect(asha.calls.start(conversationId, "audio")).rejects.toMatchObject({ code: "blocked" });
    expect(signalsSeen(s)).toEqual([]);
    expect(ben.views).toHaveLength(0);
  });
});

describe("CL-1: several devices", () => {
  it("rings every device of the person called; one answers, the others stop and later say how long it lasted", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const asha2 = phone(s, await addDevice(s, ASHA, { sameIdentityAs: asha.device }));
    const ben = phone(s, await addDevice(s, BEN));
    const ben2 = phone(s, await addDevice(s, BEN, { sameIdentityAs: ben.device }));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;

    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "Ben's first device to ring");
    await until(phaseIs(ben2, "incoming"), "Ben's second device to ring");
    // Asha's other device knows of the call and does not ring.
    expect(asha2.views).toHaveLength(0);

    ben2.calls.accept(call.callId);
    await until(phaseIs(asha, "connected"), "the call to connect");
    await until(phaseIs(ben, "ended"), "Ben's first device to stop ringing");
    expect(ben.view()!.end).toBe("answered-elsewhere");
    expect(ben.logs).toEqual([]);
    expect(ben.media.sessions).toHaveLength(0);

    await pause(40);
    ben2.calls.hangup(call.callId);
    await until(phaseIs(asha, "ended"), "the hang-up");
    await until(() => ben.logs.length === 1 && asha2.logs.length === 1, "the watching devices to record the call");
    expect(ben.logs[0]).toMatchObject({ callId: call.callId, direction: "incoming", outcome: "completed", elsewhere: true });
    expect(asha2.logs[0]).toMatchObject({ callId: call.callId, direction: "outgoing", outcome: "completed", elsewhere: true });
    expect(ben.logs[0]!.durationSeconds).toBeGreaterThanOrEqual(0);
    expect(ben2.logs.map((entry) => `${entry.outcome}:${entry.elsewhere}`)).toEqual(["completed:false"]);
    expect(asha.logs.map((entry) => `${entry.outcome}:${entry.elsewhere}`)).toEqual(["completed:false"]);
  });

  it("a decline on one device stops the ringing on the other", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    const ben2 = phone(s, await addDevice(s, BEN, { sameIdentityAs: ben.device }));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const call = await asha.calls.start(conversationId, "audio");
    await until(() => phaseIs(ben, "incoming")() && phaseIs(ben2, "incoming")(), "both devices to ring");
    ben.calls.decline(call.callId);
    await until(phaseIs(ben2, "ended"), "the other device to stop");
    expect(ben2.view()!.end).toBe("declined-elsewhere");
    expect(ben2.logs).toEqual([expect.objectContaining({ outcome: "declined", elsewhere: true })]);
    await until(phaseIs(asha, "ended"), "Asha to hear");
    expect(asha.view()!.end).toBe("declined");
  });

  it("when two devices answer at once, the caller takes one and tells the other it was not taken", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    const ben2 = phone(s, await addDevice(s, BEN, { sameIdentityAs: ben.device }));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const call = await asha.calls.start(conversationId, "audio");
    await until(() => phaseIs(ben, "incoming")() && phaseIs(ben2, "incoming")(), "both devices to ring");
    ben.calls.accept(call.callId);
    ben2.calls.accept(call.callId);
    await until(phaseIs(asha, "connected"), "the call to connect");
    await until(() => [ben, ben2].some((who) => who.view()!.phase === "ended"), "the device that was not taken to stop");
    const [taken, dropped] = ben.view()!.phase === "ended" ? [ben2, ben] : [ben, ben2];
    await until(phaseIs(taken, "connected"), "the taken device to connect");
    expect(dropped.view()!.end).toBe("answered-elsewhere");
    expect(dropped.session()!.closed).toBe(true);
    // The dropped device giving up did not disturb the call.
    await pause(200);
    expect(asha.calls.current()!.phase).toBe("connected");
    expect(taken.calls.current()!.phase).toBe("connected");
  });

  it("holds the call to the device that answered: another device of the same person cannot end it or feed it candidates", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    const rogue = await addDevice(s, BEN, { sameIdentityAs: ben.device }); // no call manager: speaks by hand
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    const callId = await connected(asha, ben, conversationId);
    const taken = asha.session()!.candidatesTaken;
    await sendCallSignal(hostOf(rogue), conversationId, callId, { type: "candidates", candidates: [{ candidate: `candidate:9 1 udp 1 203.0.113.9 9 typ host x-cert ${FP_B}` }] });
    await sendCallSignal(hostOf(rogue), conversationId, callId, { type: "hangup", reason: "ended" });
    await settle([asha.device, ben.device, rogue]);
    await pause(50);
    expect(asha.calls.current()).toMatchObject({ callId, phase: "connected" });
    expect(ben.calls.current()).toMatchObject({ callId, phase: "connected" });
    expect(asha.session()!.candidatesTaken).toBe(taken);
    expect(asha.session()!.presented).toBe(ben.session()!.certificate);
  });
});

describe("CL-1: a device that was away, or is older", () => {
  it("does not ring for a call that is over when it comes back: it records a missed call, once", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA), QUICK);
    const benDevice = await addDevice(s, BEN, { connect: false });
    const ben = phone(s, benDevice, QUICK);
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the call to ring out");
    expect(asha.view()!.end).toBe("no-answer");

    connect(s, benDevice);
    await until(() => ben.logs.length === 1, "the missed call to be recorded");
    expect(ben.logs[0]).toMatchObject({ direction: "incoming", outcome: "missed", elsewhere: false, peerUserId: ASHA });
    expect(ben.views).toHaveLength(0);
    // The offer and the hang-up were acknowledged like any envelope: nothing waits to ring again.
    await settle([benDevice]);
    expect(s.mailboxes.get(benDevice.deviceId)!.length).toBe(0);
  });

  it("does not ring for an old offer even when no hang-up follows it", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA), QUICK);
    const benDevice = await addDevice(s, BEN, { connect: false });
    const ben = phone(s, benDevice, QUICK);
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await asha.calls.start(conversationId, "audio");
    await until(() => signalsSeen(s, ASHA).includes("offer"), "the offer");
    asha.calls.stop();
    await pause(QUICK.ringMs + 50);
    connect(s, benDevice);
    await until(() => ben.logs.length === 1, "the missed call to be recorded");
    expect(ben.logs[0]!.outcome).toBe("missed");
    expect(ben.views).toHaveLength(0);
  });

  it("tells old from new by the server's clock, not its own", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA));
    const ben = phone(s, await addDevice(s, BEN));
    // Ben's device believes it is an hour later than it is.
    ben.host.now = () => Date.now() + 3_600_000;
    const skewed = new RelaySource({
      now: () => Date.now() + 3_600_000,
      fetch: async () => (s.route(BEN, "POST", "/calls/relay-credentials", new URLSearchParams(), undefined, null) as unknown as { data: never }).data,
    });
    ben.calls.stop();
    const { CallManager } = await import("@web-console-next/lib/up/calls/call-manager");
    const calls = new CallManager({ host: ben.host, media: ben.media as never, relay: skewed, timings: STEADY });
    const phases: string[] = [];
    calls.subscribe((event) => event.type === "call" && phases.push(event.call.phase));
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await asha.calls.start(conversationId, "audio");
    await until(() => phases.includes("incoming"), "the wrong-clocked device to ring all the same");
    calls.stop();
  });

  it("a client that does not know calls acks the signals, shows nothing, and the caller hears no answer", async () => {
    const s = server();
    const asha = phone(s, await addDevice(s, ASHA), QUICK);
    const old = await addDevice(s, BEN); // a messenger with nothing listening for calls
    const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the call to ring out");
    expect(asha.view()).toMatchObject({ end: "no-answer", ringing: false });
    await settle([old]);
    expect(await thread(old, conversationId)).toHaveLength(0);
    expect(s.mailboxes.get(old.deviceId)!.length).toBe(0);
  });

  it("lets one person ring a device only so often; further calls are recorded as missed without ringing", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    for (let i = 0; i < RING_LIMIT.count + 2; i++) {
      const call = await asha.calls.start(conversationId, "audio");
      await until(() => signalsSeen(s, ASHA).filter((type) => type === "offer").length === i + 1, "the offer");
      if (i < RING_LIMIT.count) await until(() => ben.calls.current()?.callId === call.callId, "ringing");
      else await until(() => ben.logs.length === i + 1, "the unrung call to be recorded");
      asha.calls.hangup(call.callId);
      await until(() => ben.calls.current() === null, "the ringing to stop");
    }
    const rung = ben.views.filter((view) => view.phase === "incoming").length;
    expect(rung).toBe(RING_LIMIT.count);
    expect(ben.logs).toHaveLength(RING_LIMIT.count + 2);
    expect(ben.logs.every((entry) => entry.outcome === "missed")).toBe(true);
  }, 30_000);
});
