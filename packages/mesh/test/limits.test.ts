import { describe, expect, it } from "vitest";
import {
  BROADCAST_HINT,
  DEFAULT_TTL,
  PEER_PACKETS_PER_MINUTE,
  PacketKind,
  RelayStore,
  STORE_MAX_BYTES,
  STORE_MAX_BYTES_PER_PEER,
  recipientHint,
  utcDay,
} from "../src";
import { randomBytes } from "../src/bytes";
import { SimNetwork } from "../src/testing/sim";
import { ORG, join, newSigner, phone } from "./fixtures";

// up-mesh MS-11: every limit the threat model's mesh section names, tested.

describe("the mesh's limits", () => {
  it("are the numbers the threat model states", () => {
    expect(DEFAULT_TTL).toBe(7);
    expect(PEER_PACKETS_PER_MINUTE).toBe(600);
    expect(STORE_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(STORE_MAX_BYTES_PER_PEER).toBe(2 * 1024 * 1024);
  });

  it("a neighbour that sends more packets a minute than allowed loses its link", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s, ORG, { peerPacketsPerMinute: 20 });
    const mal = await join(net, phone(s, "mal", net.now()), s);
    net.connect("mal", "ana", { relinkMs: 600_000 });
    net.run(1000);
    for (let i = 0; i < 20; i++) mal.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(i) });
    net.run(1000);
    expect(ana.received).toHaveLength(20);
    expect(ana.closed).toEqual([]);
    for (let i = 0; i < 5; i++) mal.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(i) });
    net.run(1000);
    expect(ana.received).toHaveLength(20);
    expect(ana.closed).toEqual(["rate_limited"]);
  });

  it("one neighbour's packets take at most its share of the relay store; nobody else's are pushed out", () => {
    const store = new RelayStore({ maxBytesPerSource: 3000 });
    const packet = () => ({ kind: PacketKind.envelope, id: randomBytes(16), ttl: 3, to: randomBytes(16), created: 0, body: randomBytes(961) });
    const mine = packet();
    store.put(mine, 0, "dev_other");
    for (let i = 0; i < 10; i++) store.put(packet(), i, "dev_flooder");
    expect(store.bytesFrom("dev_flooder")).toBeLessThanOrEqual(3000);
    expect(store.bytesFrom("dev_other")).toBe(1000);
    expect(store.get(mine.id, 10)).not.toBeNull();
  });

  it("a packet asking for more hops than the mesh allows gets the mesh's TTL", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const names = Array.from({ length: 11 }, (_, i) => `p${i}`);
    const p: Record<string, Awaited<ReturnType<typeof join>>> = {};
    for (const n of names) p[n] = await join(net, phone(s, n, net.now()), s);
    for (let i = 0; i + 1 < names.length; i++) net.connect(names[i]!, names[i + 1]!);
    net.run(5000);
    p.p0!.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(1), ttl: 200 });
    net.run(5000);
    // The first neighbour takes it with 7 relays left: it reaches 8 hops and no further.
    expect(names.map((n) => p[n]!.received.length)).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("drops packets dated too far in the future or older than the store keeps anything", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const fast = await join(net, phone(s, "fast", net.now()), s, ORG, { clockOffsetMs: 20 * 60_000 });
    const slow = await join(net, phone(s, "slow", net.now()), s, ORG, { clockOffsetMs: -13 * 3_600_000 });
    const fine = await join(net, phone(s, "fine", net.now()), s, ORG, { clockOffsetMs: 5 * 60_000 });
    net.connect("fast", "ana");
    net.connect("slow", "ana");
    net.connect("fine", "ana");
    net.run(2000);
    for (const sender of [fast, slow, fine]) sender.node.send({ kind: PacketKind.envelope, to: BROADCAST_HINT, body: Uint8Array.of(9) });
    net.run(2000);
    expect(ana.received.map((r) => r.from)).toEqual(["dev_fine"]);
  });

  it("recipient hints rotate daily: a packet carrying an old day's hint is not delivered", async () => {
    const net = new SimNetwork();
    const s = newSigner();
    const ana = await join(net, phone(s, "ana", net.now()), s);
    const ben = await join(net, phone(s, "ben", net.now()), s);
    net.connect("ana", "ben");
    net.run(1000);
    const today = utcDay(net.now());
    for (const day of [today, today - 1, today - 2, today + 3]) {
      ana.node.send({ kind: PacketKind.envelope, to: await recipientHint(ORG, "dev_ben", day), body: Uint8Array.of(day & 0xff) });
    }
    net.run(1000);
    // Today's and yesterday's (clocks near midnight) reach Ben; older or later days' do not.
    expect(ben.received.map((r) => r.body[0])).toEqual([today & 0xff, (today - 1) & 0xff]);
    expect(await recipientHint(ORG, "dev_ben", today)).not.toEqual(await recipientHint(ORG, "dev_ben", today + 1));
  });
});
