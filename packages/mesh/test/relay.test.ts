import { describe, expect, it } from "vitest";
import { BROADCAST_HINT, PacketKind, RelayStore, recipientHint, utcDay } from "../src";
import { hex, randomBytes } from "../src/bytes";
import { SimNetwork } from "../src/testing/sim";
import { ORG, type Joined, join, newSigner, phone } from "./fixtures";

const hintFor = (device: string, nowMs: number) => recipientHint(ORG, device, utcDay(nowMs));

async function phones(net: SimNetwork, names: string[]) {
  const s = newSigner();
  const out: Record<string, Joined> = {};
  for (const n of names) out[n] = await join(net, phone(s, n, net.now()), s);
  return out;
}

describe("multi-hop relay (MS-8)", () => {
  it("three phones in a line: A reaches C and C reaches A through B", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b", "c"]);
    net.connect("a", "b", { mtu: 185 });
    net.connect("b", "c", { mtu: 185 });
    net.run(2000);
    expect(p.a!.node.openPeers().map((x) => x.claims.device)).toEqual(["dev_b"]); // A and C are out of each other's range

    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(1) });
    p.c!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_a", net.now()), body: Uint8Array.of(2) });
    net.run(2000);
    expect(p.c!.received).toEqual([{ body: Uint8Array.of(1), from: "dev_b" }]);
    expect(p.a!.received).toEqual([{ body: Uint8Array.of(2), from: "dev_b" }]);
    expect(p.b!.received).toEqual([]); // B carried both, read neither
    // Both reached their phones: the acks emptied every store.
    for (const x of Object.values(p)) expect(x.node.held.packets).toBe(0);
  });

  it("stops relaying when the TTL runs out", async () => {
    const net = new SimNetwork();
    const names = ["p0", "p1", "p2", "p3", "p4", "p5"];
    const p = await phones(net, names);
    for (let i = 0; i + 1 < names.length; i++) net.connect(names[i]!, names[i + 1]!);
    net.run(3000);
    // ttl 2: the first hop receives it with 2 relays left, so it reaches 3 hops and no further.
    p.p0!.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(7), ttl: 2 });
    net.run(3000);
    expect(names.map((n) => p[n]!.received.length)).toEqual([0, 1, 1, 1, 0, 0]);
  });
});

describe("store-and-forward (MS-8)", () => {
  it("a message for a phone that is not there is delivered when it arrives, without the sender", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b", "c"]);
    net.connect("a", "b");
    net.run(1000);
    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(42) });
    net.run(1000);
    expect(p.b!.node.held.packets).toBe(1);

    net.disconnect("a", "b"); // A leaves
    net.run(3 * 3_600_000); // three hours later…
    net.connect("c", "b"); // …C comes into B's range
    net.run(5000);
    expect(p.c!.received).toEqual([{ body: Uint8Array.of(42), from: "dev_b" }]);
    expect(p.b!.node.held.packets).toBe(0); // C's ack cleared B's copy
  });

  it("forgets what it held after 12 hours", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b", "c"]);
    net.connect("a", "b");
    net.run(1000);
    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(1) });
    net.run(1000);
    net.disconnect("a", "b");
    net.run(13 * 3_600_000);
    net.connect("c", "b");
    net.run(5000);
    expect(p.c!.received).toEqual([]);
  });

  it("holds at most its byte cap, dropping the oldest first", () => {
    const store = new RelayStore({ maxBytes: 3000, maxAgeMs: 1000 });
    const packet = (n: number) => ({ kind: PacketKind.envelope, id: Uint8Array.of(n, ...randomBytes(15)), ttl: 3, to: BROADCAST_HINT, created: 0, body: randomBytes(961) });
    const ps = [1, 2, 3, 4].map(packet);
    ps.forEach((x, i) => store.put(x, i));
    expect(store.bytes).toBeLessThanOrEqual(3000);
    expect(store.ids(3).map((id) => id[0])).toEqual([2, 3, 4]);
    expect(store.ids(1003).map((id) => id[0])).toEqual([4]); // 2 and 3 are older than a second by now
  });
});

describe("a 20-phone mesh with 10 % loss", () => {
  it("delivers every message exactly once, within the TTL and the store caps", async () => {
    const net = new SimNetwork({ seed: 2026 });
    const names = Array.from({ length: 20 }, (_, i) => `n${i}`);
    const p = await phones(net, names);
    // A ring with chords: every phone has 3-4 neighbours; the diameter is well within TTL 7.
    for (let i = 0; i < 20; i++) {
      net.connect(names[i]!, names[(i + 1) % 20]!, { mtu: 185, loss: 0.1, relinkMs: 300 });
      if (i % 2 === 0) net.connect(names[i]!, names[(i + 7) % 20]!, { mtu: 185, loss: 0.1, relinkMs: 300 });
    }
    net.run(60_000);

    const sent = new Map<string, string>(); // packet id -> recipient
    for (let i = 0; i < 20; i++) {
      const to = names[(i * 7 + 3) % 20]!;
      const { packet } = p[names[i]!]!.node.send({ kind: PacketKind.envelope, to: await hintFor(`dev_${to}`, net.now()), body: randomBytes(300) });
      sent.set(hex(packet.id), to);
      net.run(2000);
    }
    net.run(20 * 60_000);

    const deliveries = new Map<string, number>();
    for (const n of names) {
      for (const r of p[n]!.received) {
        const key = `${n}:${hex(r.body.subarray(0, 8))}`;
        deliveries.set(key, (deliveries.get(key) ?? 0) + 1);
      }
    }
    // Every recipient got its message, and nobody got anything twice.
    const perRecipient = names.map((n) => p[n]!.received.length);
    const expected = names.map((n) => [...sent.values()].filter((to) => to === n).length);
    expect(perRecipient).toEqual(expected);
    expect([...deliveries.values()].every((c) => c === 1)).toBe(true);
    for (const n of names) expect(p[n]!.node.held.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
  }, 60_000);
});

describe("the relay switch (MS-14)", () => {
  it("counts what a phone holds for others apart from its own waiting messages", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b", "c"]);
    net.connect("a", "b");
    net.run(1000);
    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: new Uint8Array(100) });
    p.b!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: new Uint8Array(40) });
    net.run(1000);
    // A holds its own message and B's; B holds its own and A's.
    expect(p.a!.node.held.packets).toBe(2);
    expect(p.a!.node.heldForOthers).toMatchObject({ messages: 1, packets: 1 });
    expect(p.b!.node.heldForOthers).toMatchObject({ messages: 1, packets: 1 });
    expect(p.b!.node.heldForOthers.bytes).toBeGreaterThan(100);
    expect(p.a!.node.heldForOthers.bytes).toBeLessThan(p.b!.node.heldForOthers.bytes);
  });

  it("off: a phone neither relays nor holds for others, and still sends and receives its own", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const a = await join(net, phone(s, "a", net.now()), s);
    const b = await join(net, phone(s, "b", net.now()), s, ORG, { relay: false });
    const c = await join(net, phone(s, "c", net.now()), s);
    net.connect("a", "b");
    net.connect("b", "c");
    net.run(2000);

    a.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(1) });
    net.run(2000);
    expect(c.received).toEqual([]); // B did not carry it on
    expect(b.node.heldForOthers).toEqual({ messages: 0, packets: 0, bytes: 0 });
    expect(b.node.held.packets).toBe(0);

    // What is for B still arrives, and B's own still goes out and waits for a phone not in range.
    a.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_b", net.now()), body: Uint8Array.of(2) });
    b.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(3) });
    b.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_zed", net.now()), body: Uint8Array.of(4) });
    net.run(2000);
    expect(b.received).toEqual([{ body: Uint8Array.of(2), from: "dev_a" }]);
    expect(c.received).toEqual([{ body: Uint8Array.of(3), from: "dev_b" }]);
    expect(b.node.held.packets).toBe(1); // its own, for the phone that is not here
    expect(b.node.heldForOthers.packets).toBe(0);
  });

  it("turned off while holding: drops what it held for others, keeps its own; turned on again it relays", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b", "c"]);
    net.connect("a", "b");
    net.run(1000);
    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(1) });
    p.b!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(2) });
    net.run(1000);
    expect(p.b!.node.held.packets).toBe(2);

    p.b!.node.setRelaying(false);
    expect(p.b!.node.relays).toBe(false);
    expect(p.b!.node.held.packets).toBe(1);
    expect(p.b!.node.heldForOthers.packets).toBe(0);

    p.b!.node.setRelaying(true);
    net.connect("b", "c");
    net.run(2000);
    p.a!.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c", net.now()), body: Uint8Array.of(9) });
    net.run(2000);
    expect(p.c!.received.map((r) => r.body[0]).sort()).toEqual([2, 9]);
  });

  it("closeLinks ends every link and tells the page", async () => {
    const net = new SimNetwork();
    const p = await phones(net, ["a", "b"]);
    net.connect("a", "b");
    net.run(1000);
    expect(p.a!.node.openPeers()).toHaveLength(1);
    p.a!.node.closeLinks();
    expect(p.a!.node.openPeers()).toHaveLength(0);
    expect(p.a!.closed).toEqual(["closed"]);
  });
});
