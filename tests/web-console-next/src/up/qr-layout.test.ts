/**
 * The safety-number QR encoder, against published reference values and an
 * independent reader; and the thread and list layout rules.
 */
import { encodeQr, reedSolomon, type QrMatrix } from "@web-console-next/lib/up/qr";
import type { ConversationRecord, StoredMessage } from "@web-console-next/lib/up/message-store";
import { dateChipLabel, layoutThread, listTime, safetyNumberRows, unreadLabel, visibleConversations } from "@web-console-next/lib/up/thread-layout";

describe("QR encoder", () => {
  it("computes Reed–Solomon codewords as the standard's worked example (HELLO WORLD, 1-M)", () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomon(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  // ISO/IEC 18004 Table C.1, error correction level M (indicator 00), masks 0..7.
  const FORMAT_M = [
    "101010000010010",
    "101000100100101",
    "101111001111100",
    "101101101001011",
    "100010111111001",
    "100000011001110",
    "100111110010111",
    "100101010100000",
  ];

  function formatBits(qr: QrMatrix): { first: string; second: string } {
    const m = qr.modules;
    const size = qr.size;
    const bit = (x: number, y: number) => (m[y]![x] ? "1" : "0");
    // Bits 14..0, most significant first, read along both copies.
    const firstPositions: [number, number][] = [];
    for (let i = 0; i <= 5; i++) firstPositions.push([8, i]);
    firstPositions.push([8, 7], [8, 8], [7, 8]);
    for (let i = 9; i < 15; i++) firstPositions.push([14 - i, 8]);
    const secondPositions: [number, number][] = [];
    for (let i = 0; i < 8; i++) secondPositions.push([size - 1 - i, 8]);
    for (let i = 8; i < 15; i++) secondPositions.push([8, size - 15 + i]);
    const read = (positions: [number, number][]) => positions.map(([x, y]) => bit(x, y)).reverse().join("");
    return { first: read(firstPositions), second: read(secondPositions) };
  }

  /** An independent reader: unmask, walk the zigzag, de-interleave, check the ECC, parse byte mode. */
  function read(qr: QrMatrix): Uint8Array {
    const { size, version, modules } = qr;
    const format = formatBits(qr).first;
    const mask = FORMAT_M.indexOf(format);
    const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const reserve = (x: number, y: number) => {
      if (x >= 0 && y >= 0 && x < size && y < size) reserved[y]![x] = true;
    };
    for (let i = 0; i < size; i++) {
      reserve(6, i);
      reserve(i, 6);
    }
    for (const [cx, cy] of [[0, 0], [size - 8, 0], [0, size - 8]] as const) {
      for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) reserve(cx + dx, cy + dy); // finder + separator
    }
    for (let i = 0; i < 9; i++) {
      reserve(8, i);
      reserve(i, 8);
    }
    for (let i = 0; i < 8; i++) {
      reserve(size - 1 - i, 8);
      reserve(8, size - 1 - i);
    }
    const align = version === 1 ? [] : version < 7 ? [6, 4 * version + 10] : [];
    for (const ay of align) for (const ax of align) {
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === align.at(-1)) || (ay === 6 && ax === align.at(-1))) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) reserve(ax + dx, ay + dy);
    }
    const bits: number[] = [];
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) {
        const y = upward ? size - 1 - v : v;
        for (const x of [right, right - 1]) {
          if (reserved[y]![x]) continue;
          const masked = [
            (x + y) % 2 === 0,
            y % 2 === 0,
            x % 3 === 0,
            (x + y) % 3 === 0,
            (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
            ((x * y) % 2) + ((x * y) % 3) === 0,
            (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
            (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
          ][mask]!;
          bits.push((modules[y]![x] ? 1 : 0) ^ (masked ? 1 : 0));
        }
      }
      upward = !upward;
    }
    const codewords: number[] = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    // Versions 1..6 at level M: 1, 1, 1, 2, 2, 4 blocks of equal length.
    const blocks = [1, 1, 1, 2, 2, 4][version - 1]!;
    const ecc = [10, 16, 26, 18, 24, 16][version - 1]!;
    const total = [26, 44, 70, 100, 134, 172][version - 1]!;
    const per = total / blocks;
    const split: number[][] = Array.from({ length: blocks }, () => []);
    for (let i = 0; i < total; i++) split[i % blocks]!.push(codewords[i]!);
    const data: number[] = [];
    for (const block of split) {
      const dataPart = block.slice(0, per - ecc);
      expect(reedSolomon(dataPart, ecc)).toEqual(block.slice(per - ecc));
      data.push(...dataPart);
    }
    const stream = data.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1));
    const take = (n: number) => stream.splice(0, n).reduce((a, b) => (a << 1) | b, 0);
    expect(take(4)).toBe(0b0100);
    const length = take(8);
    return Uint8Array.from({ length }, () => take(8));
  }

  it("lays out finder patterns, timing and format information as the standard does", () => {
    const qr = encodeQr(new TextEncoder().encode("hello"));
    expect(qr.version).toBe(1);
    expect(qr.size).toBe(21);
    const row = (y: number, x0: number) => qr.modules[y]!.slice(x0, x0 + 7).map((dark) => (dark ? 1 : 0)).join("");
    expect([0, 1, 2, 3, 4, 5, 6].map((y) => row(y, 0))).toEqual(["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"]);
    expect(qr.modules[6]!.slice(8, 13).map((dark) => (dark ? 1 : 0)).join("")).toBe("10101");
    const { first, second } = formatBits(qr);
    expect(FORMAT_M).toContain(first);
    expect(second).toBe(first);
    expect(qr.modules[qr.size - 8]![8]).toBe(true); // the dark module
  });

  it.each([1, 20, 40, 72, 84, 100])("an independent reader gets back %i bytes", (length) => {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) & 0xff);
    const qr = encodeQr(bytes);
    expect(qr.version).toBeLessThanOrEqual(6);
    expect(read(qr)).toEqual(bytes);
  });

  it("chooses the smallest version that fits (a scannable fingerprint, ~80 bytes, is version 5)", () => {
    expect(encodeQr(new Uint8Array(14)).version).toBe(1);
    expect(encodeQr(new Uint8Array(15)).version).toBe(2);
    expect(encodeQr(new Uint8Array(84)).version).toBe(5);
    expect(encodeQr(new Uint8Array(85)).version).toBe(6);
    expect(() => encodeQr(new Uint8Array(300))).toThrow();
  });

  it("writes version information from version 7 (ISO/IEC 18004 Table D.1: 7 is 000111110010010100)", () => {
    const qr = encodeQr(new Uint8Array(110));
    expect(qr.version).toBe(7);
    const bits: number[] = [];
    for (let i = 17; i >= 0; i--) bits.push(qr.modules[Math.floor(i / 3)]![qr.size - 11 + (i % 3)] ? 1 : 0);
    expect(bits.join("")).toBe("000111110010010100");
  });
});

// ---------------------------------------------------------------------------

const CNV = "cnv_" + "1".repeat(32);
const msg = (id: string, sortAt: string, over: Partial<StoredMessage> = {}): StoredMessage => ({
  id,
  conversationId: CNV,
  sortAt,
  kind: "text",
  senderUserId: "usr_b",
  mine: false,
  body: id,
  sentAt: sortAt,
  ...over,
});

describe("thread layout", () => {
  const now = new Date(2026, 11, 10, 15, 0);
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();

  it("puts a date chip before each day: Today, Yesterday, a weekday, then the date", () => {
    expect(dateChipLabel(at(10, 9), now, "en-GB")).toBe("Today");
    expect(dateChipLabel(at(9, 23), now, "en-GB")).toBe("Yesterday");
    expect(dateChipLabel(at(7, 9), now, "en-GB")).toBe("Monday");
    expect(dateChipLabel(at(1, 9), now, "en-GB")).toBe("1 December");
    expect(dateChipLabel(new Date(2025, 5, 3).toISOString(), now, "en-GB")).toBe("3 June 2025");
    const items = layoutThread([msg("a", at(9, 10)), msg("b", at(10, 9)), msg("c", at(10, 9, 1))], now, "en-GB");
    expect(items.map((item) => (item.type === "date" ? item.label : item.key))).toEqual(["Yesterday", "a", "Today", "b", "c"]);
  });

  it("gives the first bubble of a run its tail; a new sender, five minutes, or a new day starts a run", () => {
    const items = layoutThread(
      [
        msg("a", at(10, 9)),
        msg("b", at(10, 9, 1)),
        msg("c", at(10, 9, 2), { mine: true, senderUserId: "usr_a" }),
        msg("d", at(10, 9, 20), { mine: true, senderUserId: "usr_a" }),
      ],
      now,
    ).filter((item) => item.type === "message");
    expect(items.map((item) => item.type === "message" && item.firstOfRun)).toEqual([true, false, true, true]);
    expect(items.map((item) => item.type === "message" && item.lastOfRun)).toEqual([false, true, true, true]);
  });

  it("shows the time on a chat row: the time today, Yesterday, a weekday, then a short date", () => {
    expect(listTime(at(10, 9, 5), now, "en-GB")).toBe("9:05");
    expect(listTime(at(9, 9), now, "en-GB")).toBe("Yesterday");
    expect(listTime(at(6, 9), now, "en-GB")).toBe("Sunday");
    expect(listTime(at(1, 9), now, "en-GB")).toBe("01/12/26");
  });
});

describe("the chat list", () => {
  const conversation = (id: string, over: Partial<ConversationRecord>): ConversationRecord => ({
    id,
    kind: "direct",
    peerUserId: `usr_${id}`,
    memberIds: [],
    devices: null,
    last: { id: "m", kind: "text", preview: "hi", mine: false, at: "2026-12-10T10:00:00.000Z" },
    lastActivityAt: "2026-12-10T10:00:00.000Z",
    unread: 0,
    createdAt: "2026-12-10T09:00:00.000Z",
    ...over,
  });
  const list = [
    conversation("old", { lastActivityAt: "2026-12-09T10:00:00.000Z" }),
    conversation("new", { lastActivityAt: "2026-12-10T12:00:00.000Z", unread: 3 }),
    conversation("empty", { last: null }),
  ];
  const nameOf = (c: ConversationRecord) => (c.id === "new" ? "Ben" : c.id === "old" ? "Chiara" : "Dmitri");

  it("orders by latest activity and leaves out chats with nothing in them, unless open", () => {
    expect(visibleConversations(list, { filter: "all", query: "", activeId: null, nameOf }).map((c) => c.id)).toEqual(["new", "old"]);
    expect(visibleConversations(list, { filter: "all", query: "", activeId: "empty", nameOf }).map((c) => c.id)).toContain("empty");
  });

  it("filters by the chips and the search", () => {
    expect(visibleConversations(list, { filter: "unread", query: "", activeId: null, nameOf }).map((c) => c.id)).toEqual(["new"]);
    expect(visibleConversations(list, { filter: "groups", query: "", activeId: null, nameOf })).toEqual([]);
    expect(visibleConversations(list, { filter: "all", query: "chi", activeId: null, nameOf }).map((c) => c.id)).toEqual(["old"]);
  });

  it("caps the pill at 99+ and shows the safety number as three rows of four groups", () => {
    expect(unreadLabel(7)).toBe("7");
    expect(unreadLabel(120)).toBe("99+");
    const rows = safetyNumberRows("123456789012345678901234567890123456789012345678901234567890");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(["12345", "67890", "12345", "67890"]);
  });
});
