import { describe, expect, it } from "vitest";
import { BROADCAST_HINT, MeshTrust, PacketKind, recipientHint, utcDay } from "../src";
import { randomBytes } from "../src/bytes";
import { SimNetwork } from "../src/testing/sim";
import { ORG, join, mc, newSigner, phone, revocations, signed } from "./fixtures";

async function hintFor(device: string, nowMs: number) {
  return recipientHint(ORG, device, utcDay(nowMs));
}

describe("Noise XX in packages/crypto's WebAssembly", () => {
  it("is the pattern the design names, and both sides end with the same handshake hash", () => {
    const a = mc.generateKeyPair();
    const b = mc.generateKeyPair();
    const i = mc.handshake(true, a.privateKey, Uint8Array.of(1));
    const r = mc.handshake(false, b.privateKey, Uint8Array.of(1));
    r.readMessage(i.writeMessage(new Uint8Array()));
    expect(i.readMessage(r.writeMessage(Uint8Array.of(7)))).toEqual(Uint8Array.of(7));
    expect(r.readMessage(i.writeMessage(Uint8Array.of(8)))).toEqual(Uint8Array.of(8));
    expect(i.remoteStatic()).toEqual(b.publicKey);
    expect(r.remoteStatic()).toEqual(a.publicKey);
    const ti = i.intoTransport();
    const tr = r.intoTransport();
    const sealed = ti.encrypt(Uint8Array.of(1, 2, 3));
    expect(sealed.length).toBe(3 + 16);
    expect(tr.decrypt(sealed)).toEqual(Uint8Array.of(1, 2, 3));
    expect(() => tr.decrypt(sealed)).toThrow(); // a replay is refused: nonces only go forward
  });

  it("fails when the two sides disagree on the prologue (the workspace)", () => {
    const i = mc.handshake(true, mc.generateKeyPair().privateKey, Uint8Array.of(1));
    const r = mc.handshake(false, mc.generateKeyPair().privateKey, Uint8Array.of(2));
    r.readMessage(i.writeMessage(new Uint8Array()));
    expect(() => i.readMessage(r.writeMessage(new Uint8Array()))).toThrow();
  });

  it("verifies Ed25519 and refuses anything else", () => {
    const s = newSigner();
    const { payload, signature } = signed(s, { hello: 1 });
    const key = Buffer.from(s.key.publicKey, "base64");
    const sig = Buffer.from(signature, "base64url");
    const msg = Buffer.from(payload, "ascii");
    expect(mc.ed25519Verify(key, msg, sig)).toBe(true);
    expect(mc.ed25519Verify(key, Buffer.concat([msg, Buffer.of(0)]), sig)).toBe(false);
    expect(mc.ed25519Verify(key.subarray(1), msg, sig)).toBe(false);
    expect(mc.ed25519Verify(key, msg, sig.subarray(1))).toBe(false);
  });
});

describe("a link between two phones of the same workspace", () => {
  it("opens, proves who is on each side, and carries a 2 KB packet over a 185-byte MTU", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben", { mtu: 185 });
    net.run(1000);
    expect(ana.opened).toEqual(["dev_ben"]);
    expect(ben.opened).toEqual(["dev_ana"]);

    const body = randomBytes(2000);
    const { links } = ana.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_ben", net.now()), body });
    expect(links).toBe(1);
    net.run(1000);
    expect(ben.received).toEqual([{ body, from: "dev_ana" }]);
    expect(ana.received).toEqual([]);
    expect(Math.max(...net.chunks.map((c) => c.bytes))).toBeLessThanOrEqual(185);
  });

  it("delivers a broadcast to every neighbour and a packet for someone else to no one", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben");
    net.run(1000);
    ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(1) });
    ana.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_cy", net.now()), body: Uint8Array.of(2) });
    net.run(1000);
    expect(ben.received.map((r) => [...r.body])).toEqual([[1]]);
  });

  it("puts packets on the wire only in padding buckets", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben", { mtu: 8192 });
    net.run(1000);
    const before = net.chunks.length;
    for (const size of [1, 100, 300, 900, 1900, 3000]) {
      ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(size) });
    }
    net.run(1000);
    // chunk = 1 (whole) + 1 (frame type) + padded packet + 16 (Noise tag)
    const sizes = net.chunks.slice(before).map((c) => c.bytes - 18);
    expect(sizes).toEqual([256, 256, 512, 1024, 2048, 4096]);
  });
});

describe("a link at BLE's smallest MTU (20)", () => {
  it("carries a small packet, and refuses one too large for 255 fragments without breaking the link", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben", { mtu: 20 });
    net.run(2000);
    expect(ben.opened).toEqual(["dev_ana"]);
    expect(ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(3500) }).links).toBe(0);
    expect(ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(1000) }).links).toBe(1);
    net.run(2000);
    expect(ben.received.map((r) => r.body.length)).toEqual([1000]);
    expect(ana.closed).toEqual([]);
  });
});

describe("a packet arriving twice", () => {
  it("is delivered once", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    const cy = await join(net, phone(s, "cy", net.now()), s);
    net.connect("ana", "cy");
    net.connect("ben", "cy");
    net.run(1000);
    const id = randomBytes(16);
    const to = await hintFor("dev_cy", net.now());
    // The same packet reaches Cy by two neighbours (as a relay would carry it, MS-8).
    ana.node.send({ kind: PacketKind.envelope, to, body: Uint8Array.of(9), id });
    ben.node.send({ kind: PacketKind.envelope, to, body: Uint8Array.of(9), id });
    ana.node.send({ kind: PacketKind.envelope, to, body: Uint8Array.of(9), id });
    net.run(1000);
    expect(cy.received.length).toBe(1);
  });
});

describe("who may link (design §3)", () => {
  async function attempt(build: (net: SimNetwork) => Promise<void>) {
    const net = new SimNetwork();
    await build(net);
    net.connect("ana", "mal", { mtu: 185, relinkMs: 600_000 });
    net.run(1000);
    return net;
  }

  it("refuses a credential from another workspace", async () => {
    const s = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      // Same signing key and the same prologue, but the credential names another workspace.
      await join(net, phone(s, "mal", net.now(), { org: "org_other" }), s);
    });
    expect(ana.opened).toEqual([]);
    expect(ana.closed).toEqual(["other_workspace"]);
  });

  it("does not link at all with a phone in another workspace's mesh", async () => {
    const s = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      await join(net, phone(s, "mal", net.now(), { org: "org_other" }), s, "org_other");
    });
    expect(ana.opened).toEqual([]);
    expect(ana.closed).toEqual(["handshake_failed"]);
  });

  it("refuses an expired credential", async () => {
    const s = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      const t = Math.floor(net.now() / 1000);
      await join(net, phone(s, "mal", net.now(), { iat: t - 15 * 86_400, exp: t - 86_400 }), s);
    });
    expect(ana.closed).toEqual(["expired"]);
  });

  it("refuses a revoked device", async () => {
    const s = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      expect(ana.trust.acceptRevocations(revocations(s, ["dev_mal"], Math.floor(net.now() / 1000)))).toBe(true);
      await join(net, phone(s, "mal", net.now()), s);
    });
    expect(ana.closed).toEqual(["revoked"]);
  });

  it("refuses a credential signed by a key the pack does not hold", async () => {
    const s = newSigner();
    const forger = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      await join(net, phone(forger, "mal", net.now(), { kid: s.key.keyId }), s);
    });
    expect(ana.closed).toEqual(["bad_signature"]);
  });

  it("refuses a stolen credential: its link key is not the one the handshake proved", async () => {
    const s = newSigner();
    let ana!: Awaited<ReturnType<typeof join>>;
    await attempt(async (net) => {
      ana = await join(net, phone(s, "ana", net.now()), s);
      const victim = phone(s, "ben", net.now());
      const mal = phone(s, "mal", net.now());
      await join(net, { ...mal, credential: victim.credential }, s);
    });
    expect(ana.closed).toEqual(["link_key_mismatch"]);
  });

  it("a bad initiator gets nothing through: the responder refuses it, and its packets are not delivered", async () => {
    // In XX the initiator finishes its side first (it sends the last message),
    // so a rogue initiator believes it is linked; the responder never is.
    const s = newSigner();
    const net = new SimNetwork();
    const t = Math.floor(net.now() / 1000);
    const mal = await join(net, phone(s, "mal", net.now(), { iat: t - 20 * 86_400, exp: t - 1 }), s);
    const ana = await join(net, phone(s, "ana", net.now()), s);
    net.connect("mal", "ana", { relinkMs: 600_000 });
    net.run(1000);
    expect(ana.closed).toEqual(["expired"]);
    expect(ana.opened).toEqual([]);
    mal.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(1) });
    net.run(1000);
    expect(ana.received).toEqual([]);
  });
});

describe("revocation lists", () => {
  it("are taken only when genuine, for this workspace and newer than the one held", () => {
    const s = newSigner();
    const trust = new MeshTrust(ORG, [s.key], mc);
    expect(trust.acceptRevocations(revocations(s, ["dev_a"], 100))).toBe(true);
    expect(trust.isRevoked("dev_a")).toBe(true);
    expect(trust.acceptRevocations(revocations(s, ["dev_b"], 90))).toBe(false);
    expect(trust.acceptRevocations(revocations(s, ["dev_b"], 200, "org_other"))).toBe(false);
    expect(trust.acceptRevocations(revocations(newSigner(s.key.keyId), ["dev_b"], 300))).toBe(false);
    expect(trust.acceptRevocations(revocations(s, ["dev_b"], 200))).toBe(true);
    expect([trust.isRevoked("dev_a"), trust.isRevoked("dev_b")]).toEqual([false, true]);
  });
});

describe("faults on a link", () => {
  it("a lost chunk closes the link; it comes back and the store delivers both packets, intact and once", async () => {
    const net = new SimNetwork({ seed: 7 });
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben", { mtu: 185 });
    net.run(1000);
    expect(ben.opened).toEqual(["dev_ana"]);
    // Drop exactly one data chunk from the middle of a fragmented packet.
    const transport = net.transport("ana");
    let n = 0;
    (ana.node as unknown as { o: { transport: typeof transport } }).o.transport = {
      send: (peer, chunk) => {
        if (n++ !== 3) transport.send(peer, chunk);
      },
    };
    ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(1500) });
    ana.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(1500) });
    net.run(40_000);
    expect([...ana.closed, ...ben.closed].some((r) => r === "decrypt_failed" || r === "bad_frame" || r === "closed")).toBe(true);
    expect(ben.received.map((r) => r.body.length)).toEqual([1500, 1500]);
    expect(Buffer.from(ben.received[0]!.body).equals(Buffer.from(ben.received[1]!.body))).toBe(false);
  });

  it("a handshake that never finishes is abandoned", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    // Ben's side comes up, but nothing Ben sends ever arrives (and nothing says so).
    (ben.node as unknown as { o: { transport: { send: () => void } } }).o.transport.send = () => undefined;
    net.connect("ben", "ana", { relinkMs: 600_000 });
    net.run(20_000);
    expect(ana.closed).toEqual(["handshake_timeout"]);
  });

  it("the simulated network carries a lossless, larger topology", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const names = ["a", "b", "c", "d", "e"];
    const phones = await Promise.all(names.map((n) => join(net, phone(s, n, net.now()), s)));
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) net.connect(names[i]!, names[j]!, { mtu: 185 });
    net.run(2000);
    for (const p of phones) expect(p.opened.length).toBe(4);
    phones[0]!.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: randomBytes(700) });
    net.run(2000);
    expect(phones.slice(1).map((p) => p.received.length)).toEqual([1, 1, 1, 1]);
  });
});
