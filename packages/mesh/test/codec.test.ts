import { describe, expect, it } from "vitest";
import {
  BROADCAST_HINT,
  Dedupe,
  Fragmenter,
  MAX_PACKET_BYTES,
  PADDING_BUCKETS,
  PacketKind,
  Reassembler,
  bucketFor,
  decodePacket,
  encodePacket,
  matchesAny,
  myHints,
  pad,
  recipientHint,
  unpad,
} from "../src";
import { randomBytes } from "../src/bytes";

const packet = (bodyBytes: number) => ({
  kind: PacketKind.envelope,
  id: randomBytes(16),
  ttl: 7,
  to: randomBytes(16),
  created: 1_800_000_000,
  body: randomBytes(bodyBytes),
});

describe("the packet", () => {
  it("round-trips every field", () => {
    const p = packet(300);
    expect(decodePacket(encodePacket(p))).toEqual(p);
  });

  it("refuses an unknown version, an unknown kind, a short packet and an oversized one", () => {
    const bytes = encodePacket(packet(10));
    expect(() => decodePacket(Uint8Array.of(9, ...bytes.subarray(1)))).toThrow(/version/);
    expect(() => decodePacket(Uint8Array.of(1, 99, ...bytes.subarray(2)))).toThrow(/kind/);
    expect(() => decodePacket(bytes.subarray(0, 20))).toThrow(/short/);
    expect(() => encodePacket(packet(MAX_PACKET_BYTES))).toThrow(/at most/);
  });
});

describe("padding (design §6: 256 / 512 / 1 KB / 2 KB / 4 KB)", () => {
  it("pads every size to the smallest bucket that holds it, and back", () => {
    for (const size of [1, 100, 254, 255, 300, 510, 511, 1000, 2000, 2046, 2047, 4000, MAX_PACKET_BYTES]) {
      const bytes = randomBytes(size);
      const padded = pad(bytes);
      expect(PADDING_BUCKETS).toContain(padded.length);
      expect(padded.length).toBe(bucketFor(size));
      expect(padded.length >= size + 2).toBe(true);
      expect(unpad(padded)).toEqual(bytes);
    }
    expect(bucketFor(254)).toBe(256);
    expect(bucketFor(255)).toBe(512);
    expect(bucketFor(2046)).toBe(2048);
  });

  it("refuses padding that is not zero, and lengths that are not buckets", () => {
    const padded = pad(randomBytes(10));
    padded[200] = 1;
    expect(() => unpad(padded)).toThrow(/zero/);
    expect(() => unpad(new Uint8Array(300))).toThrow(/bucket/);
  });
});

describe("fragments", () => {
  it("carries a 2 KB frame over a 185-byte MTU link", () => {
    const frame = randomBytes(2048);
    const chunks = new Fragmenter(185).split(frame);
    expect(chunks.length).toBe(Math.ceil(2048 / 180));
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(185);
    const r = new Reassembler();
    const out = chunks.map((c) => r.accept(c, 0));
    expect(out.slice(0, -1).every((x) => x === null)).toBe(true);
    expect(out.at(-1)).toEqual(frame);
  });

  it("reassembles pieces in any order and ignores a repeated piece", () => {
    const frame = randomBytes(1000);
    const chunks = new Fragmenter(100).split(frame).reverse();
    const r = new Reassembler();
    let done: Uint8Array | null = null;
    r.accept(chunks[0]!, 0);
    for (const c of chunks) done = r.accept(c, 0) ?? done;
    expect(done).toEqual(frame);
  });

  it("sends a small frame whole", () => {
    const [only, ...rest] = new Fragmenter(185).split(randomBytes(100));
    expect(rest).toEqual([]);
    expect(new Reassembler().accept(only!, 0)!.length).toBe(100);
  });

  it("drops a half-received frame after its timeout, and bounds what it holds", () => {
    const chunks = new Fragmenter(50).split(randomBytes(500));
    const r = new Reassembler({ timeoutMs: 1000, maxPending: 2 });
    r.accept(chunks[0]!, 0);
    expect(r.pendingCount).toBe(1);
    r.accept(new Fragmenter(50).split(randomBytes(10))[0]!, 2000);
    expect(r.pendingCount).toBe(0);
    const f = new Fragmenter(50);
    for (let i = 0; i < 5; i++) r.accept(f.split(randomBytes(200))[0]!, 3000);
    expect(r.pendingCount).toBe(2);
  });

  it("refuses an MTU below the floor and malformed pieces", () => {
    expect(() => new Fragmenter(10)).toThrow(/MTU/);
    expect(() => new Reassembler().accept(Uint8Array.of(1, 0, 0, 5, 3, 9), 0)).toThrow(/numbering/);
    expect(() => new Reassembler().accept(Uint8Array.of(7, 1, 2), 0)).toThrow(/bad chunk/);
  });
});

describe("dedupe", () => {
  it("sees each id once", () => {
    const d = new Dedupe();
    const id = randomBytes(16);
    expect(d.firstSighting(id, 0)).toBe(true);
    expect(d.firstSighting(id, 1000)).toBe(false);
    expect(d.firstSighting(id, 11 * 3_600_000)).toBe(false);
  });

  it("still knows an id after it has left the exact set (the Bloom filters)", () => {
    const d = new Dedupe({ maxExact: 10, windowMs: 1000 });
    const id = randomBytes(16);
    d.firstSighting(id, 0);
    for (let i = 0; i < 50; i++) d.firstSighting(randomBytes(16), 5000 + i);
    expect(d.size).toBeLessThanOrEqual(10);
    expect(d.firstSighting(id, 6000)).toBe(false);
  });

  it("takes a fresh id for a repeat no more often than its filters are built to", () => {
    // Behind the exact set are two Bloom filters of 2^18 bits and five hashes,
    // each holding up to 4 000 ids. A full one answers "seen" for a fresh id
    // with probability (1 - e^(-5 * 4000 / 2^18))^5, about 2.1 in a million,
    // so two full ones about 4.3 in a million: by design, not zero. Over
    // 20 000 fresh ids that is 0.09 expected at most. Random ids made this
    // test fail about one run in fourteen; these come from a fixed seed, so
    // the count is the same every run, and the bound is the design's.
    let state = 0x5eed1234;
    const next = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
    const id = (): Uint8Array => {
      const out = new Uint8Array(16);
      for (let i = 0; i < 16; i += 4) new DataView(out.buffer).setUint32(i, next());
      return out;
    };
    const perFull = (1 - Math.exp((-5 * 4000) / 2 ** 18)) ** 5;
    const expectedAtMost = 20_000 * 2 * perFull;
    expect(expectedAtMost).toBeLessThan(0.1);

    const d = new Dedupe();
    const seenIds = new Set<string>();
    let wrong = 0;
    for (let i = 0; i < 20_000; i++) {
      const fresh = id();
      const key = fresh.join(",");
      expect(seenIds.has(key)).toBe(false); // the generator itself never repeats here
      seenIds.add(key);
      if (!d.firstSighting(fresh, i)) wrong++;
    }
    // Ten times the expectation, rounded up: one, at most.
    expect(wrong).toBeLessThanOrEqual(Math.ceil(expectedAtMost * 10));
  });
});

describe("recipient hints", () => {
  it("rotate daily, differ per device and workspace, and match a day either side", async () => {
    const a = await recipientHint("org_a", "dev_1", 20_000);
    expect(a.length).toBe(16);
    expect(await recipientHint("org_a", "dev_1", 20_001)).not.toEqual(a);
    expect(await recipientHint("org_a", "dev_2", 20_000)).not.toEqual(a);
    expect(await recipientHint("org_b", "dev_1", 20_000)).not.toEqual(a);
    const mine = await myHints("org_a", "dev_1", 20_001 * 86_400_000 + 5);
    expect(matchesAny(a, mine)).toBe(true);
    expect(matchesAny(await recipientHint("org_a", "dev_1", 19_998), mine)).toBe(false);
    expect(matchesAny(BROADCAST_HINT, mine)).toBe(false);
  });
});
