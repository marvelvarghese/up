/**
 * The `.upbackup` file (up-backup BK-2): it round-trips a history under a
 * passphrase or a raw key, keeps no device keys, binds every unit to its
 * place, and tells a wrong passphrase, a cut-off file and a damaged one apart.
 */
import { webcrypto } from "node:crypto";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, type ConversationRecord, type StoredMessage } from "@web-console-next/lib/up/message-store";
import {
  BackupError,
  PBKDF2_ITERATIONS,
  passphraseKey,
  rawKey,
  readBackup,
  readPreamble,
  suggestPassphrase,
  writeBackup,
  WORDS,
  type BackupRecord,
} from "@web-console-next/lib/up/backup/format";
import { historyRecords, portableConversation, restoreHistory } from "@web-console-next/lib/up/backup/history";

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto });

const HEADER = { userId: "usr_a", createdAt: "2026-12-16T10:00:00.000Z", app: "up" as const, includesAttachments: false as const };

async function* from(records: BackupRecord[]): AsyncGenerator<BackupRecord> {
  for (const r of records) yield r;
}

async function make(records: BackupRecord[], key: CryptoKey, salt = new Uint8Array(16), kdf: "pbkdf2" | "raw" = "raw", iterations = 1000) {
  const parts: Uint8Array[] = [];
  const summary = await writeBackup({ key, kdf, salt, iterations, header: HEADER }, from(records), (p) => {
    parts.push(p);
  });
  const total = parts.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return { bytes, summary };
}

const conversation = (id: string): BackupRecord => ({ t: "conversation", v: { id, kind: "direct" } });
const message = (id: string, body: string): BackupRecord => ({ t: "message", v: { id, conversationId: "c1", body } });

describe("the .upbackup format (BK-2)", () => {
  it("round-trips records under a passphrase, and says how many", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await passphraseKey("correct horse battery", salt, 1000);
    const records = [conversation("c1"), message("m1", "hello"), message("m2", "héllo ✓")];
    const { bytes, summary } = await make(records, key, salt, "pbkdf2");
    expect(summary).toEqual({ conversations: 1, messages: 2 });
    const pre = readPreamble(bytes);
    expect(pre).toMatchObject({ kdf: "pbkdf2", iterations: 1000 });
    const opened = await readBackup(bytes, await passphraseKey("correct horse battery", pre.salt, pre.iterations));
    expect(opened.header).toEqual(HEADER);
    expect(opened.records).toEqual(records);
    expect(opened.summary).toEqual(summary);
    // Nothing readable in the file.
    expect(Buffer.from(bytes).toString("latin1")).not.toContain("hello");
  });

  it("splits a large history into ~1 MiB units and reads it back whole", async () => {
    const key = await rawKey(crypto.getRandomValues(new Uint8Array(32)));
    const big = "x".repeat(10_000);
    const records = Array.from({ length: 300 }, (_, i) => message(`m${i}`, big));
    const { bytes } = await make(records, key);
    expect(bytes.length).toBeGreaterThan(3_000_000);
    expect((await readBackup(bytes, key)).records).toHaveLength(300);
  });

  it("tells a wrong passphrase from a damaged or cut-off file, before reading any record", async () => {
    const salt = new Uint8Array(16);
    const key = await passphraseKey("right one", salt, 1000);
    const { bytes } = await make([conversation("c1"), message("m1", "hi")], key, salt, "pbkdf2");

    const wrong = await passphraseKey("wrong one", salt, 1000);
    await expect(readBackup(bytes, wrong)).rejects.toMatchObject({ reason: "wrong_passphrase" });

    await expect(readBackup(bytes.slice(0, bytes.length - 10), key)).rejects.toMatchObject({ reason: "cut_off" });
    // Dropping the last unit entirely (the end marker) is also caught.
    const view = new DataView(bytes.buffer);
    let offset = 26;
    const starts: number[] = [];
    while (offset < bytes.length) {
      starts.push(offset);
      offset += 4 + view.getUint32(offset);
    }
    await expect(readBackup(bytes.slice(0, starts[starts.length - 1]), key)).rejects.toMatchObject({ reason: "cut_off" });

    const flipped = bytes.slice();
    flipped[flipped.length - 5]! ^= 0xff;
    await expect(readBackup(flipped, key)).rejects.toMatchObject({ reason: "damaged" });
  });

  it("can't be stitched: units from another backup, or in another order, don't open", async () => {
    const key = await rawKey(new Uint8Array(32).fill(7));
    const big = "y".repeat(600_000);
    const { bytes } = await make([message("a", big), message("b", big), message("c", big)], key);
    const view = new DataView(bytes.buffer);
    const units: Uint8Array[] = [];
    let offset = 26;
    while (offset < bytes.length) {
      const length = 4 + view.getUint32(offset);
      units.push(bytes.slice(offset, offset + length));
      offset += length;
    }
    expect(units.length).toBeGreaterThanOrEqual(4);
    const swapped = [bytes.slice(0, 26), units[0]!, units[2]!, units[1]!, ...units.slice(3)];
    const joined = new Uint8Array(swapped.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of swapped) {
      joined.set(p, at);
      at += p.length;
    }
    await expect(readBackup(joined, key)).rejects.toBeInstanceOf(BackupError);
  });

  it("refuses a file that isn't a backup", async () => {
    await expect(readBackup(new TextEncoder().encode("hello, this is not a backup at all"), await rawKey(new Uint8Array(32)))).rejects.toMatchObject({
      reason: "not_a_backup",
    });
  });

  it("suggests five-word passphrases from 2,048 words", () => {
    expect(new Set(WORDS).size).toBe(2048);
    expect(suggestPassphrase().split("-")).toHaveLength(5);
    expect(suggestPassphrase()).not.toBe(suggestPassphrase());
  });

  it("uses 600,000 PBKDF2 rounds by default, and says so in the file", async () => {
    expect(PBKDF2_ITERATIONS).toBe(600_000);
    const salt = new Uint8Array(16);
    const { bytes } = await make([conversation("c1")], await passphraseKey("pp", salt), salt, "pbkdf2", PBKDF2_ITERATIONS);
    expect(readPreamble(bytes).iterations).toBe(600_000);
  });
});

describe("what goes into a backup (BK-2)", () => {
  it("every conversation, then each one's messages oldest first; no device keys", async () => {
    const store = await MessageStore.open(memoryBackend(), "test.backup");
    const conv: ConversationRecord = {
      id: "cnv_1",
      kind: "group",
      peerUserId: null,
      memberIds: ["usr_a", "usr_b"],
      groupName: "Climbers",
      senderKeyId: "sk-secret",
      senderKeyDistributedTo: ["dev_1"],
      devices: [{ deviceId: "dev_1", userId: "usr_b", registrationId: 1 } as never],
      last: null,
      lastActivityAt: "2026-12-16T10:00:00.000Z",
      unread: 0,
      createdAt: "2026-12-16T09:00:00.000Z",
    };
    const messages: StoredMessage[] = Array.from({ length: 450 }, (_, i) => ({
      id: `msg_${String(i).padStart(4, "0")}`,
      conversationId: "cnv_1",
      sortAt: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString(),
      kind: "text",
      senderUserId: i % 2 ? "usr_a" : "usr_b",
      mine: i % 2 === 1,
      body: `message ${i}`,
      sentAt: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString(),
    }));
    await store.commit({ conversations: [conv], messages });
    const out: BackupRecord[] = [];
    for await (const r of historyRecords(store)) out.push(r);
    expect(out[0]).toEqual({ t: "conversation", v: portableConversation(conv) });
    expect(out[0]!.v).not.toHaveProperty("senderKeyId");
    expect(out[0]!.v).not.toHaveProperty("senderKeyDistributedTo");
    expect(out[0]!.v.devices).toBeNull();
    const bodies = out.filter((r) => r.t === "message").map((r) => r.v.body);
    expect(bodies).toHaveLength(450);
    expect(bodies[0]).toBe("message 0");
    expect(bodies[449]).toBe("message 449");
  });
});

describe("restoring a backup (BK-3)", () => {
  const conv = (id: string): ConversationRecord => ({
    id,
    kind: "direct",
    peerUserId: "usr_b",
    memberIds: ["usr_a", "usr_b"],
    devices: null,
    last: null,
    lastActivityAt: "2026-12-16T10:00:00.000Z",
    unread: 3,
    createdAt: "2026-12-16T09:00:00.000Z",
  });
  const msg = (id: string, conversationId: string, body: string): StoredMessage => ({
    id,
    conversationId,
    sortAt: "2026-12-16T09:30:00.000Z",
    kind: "text",
    senderUserId: "usr_b",
    mine: false,
    body,
    sentAt: "2026-12-16T09:30:00.000Z",
  });

  it("adds what's missing into a new device's store, and a second restore adds nothing", async () => {
    const source = await MessageStore.open(memoryBackend(), "test.source");
    await source.commit({ conversations: [conv("cnv_1"), conv("cnv_2")], messages: [msg("m1", "cnv_1", "one"), msg("m2", "cnv_2", "two")] });
    const records: BackupRecord[] = [];
    for await (const r of historyRecords(source)) records.push(r);

    const fresh = await MessageStore.open(memoryBackend(), "test.fresh");
    expect(await restoreHistory(fresh, records)).toEqual({ conversationsAdded: 2, messagesAdded: 2, skipped: 0 });
    expect(fresh.conversations().map((c) => [c.id, c.unread])).toEqual(
      expect.arrayContaining([
        ["cnv_1", 0],
        ["cnv_2", 0],
      ]),
    );
    expect((await fresh.message("m2"))?.body).toBe("two");
    expect(await restoreHistory(fresh, records)).toEqual({ conversationsAdded: 0, messagesAdded: 0, skipped: 4 });
  });

  it("never replaces what's already here, and drops messages of chats it doesn't have", async () => {
    const store = await MessageStore.open(memoryBackend(), "test.here");
    await store.commit({ conversations: [{ ...conv("cnv_1"), groupName: "kept" } as ConversationRecord], messages: [msg("m1", "cnv_1", "newer local text")] });
    const outcome = await restoreHistory(store, [
      { t: "conversation", v: conv("cnv_1") as never },
      { t: "message", v: msg("m1", "cnv_1", "old backup text") as never },
      { t: "message", v: msg("m9", "cnv_missing", "orphan") as never },
    ]);
    expect(outcome).toEqual({ conversationsAdded: 0, messagesAdded: 0, skipped: 3 });
    expect((await store.message("m1"))?.body).toBe("newer local text");
  });
});

describe("the transfer code (BK-4)", () => {
  it("carries the slot and the key, and survives line breaks from a paste", async () => {
    const { formatTransferCode, newTransferKey, parseTransferCode } = await import("@web-console-next/lib/up/backup/transfer");
    const key = newTransferKey();
    const code = formatTransferCode({ transferId: `btr_${"0f".repeat(16)}`, key });
    expect(code).toMatch(/^UPMOVE:btr_[0-9a-f]{32}:[A-Za-z0-9_-]{43}$/);
    const parsed = parseTransferCode(`${code.slice(0, 30)}\n ${code.slice(30)}`);
    expect(parsed?.transferId).toBe(`btr_${"0f".repeat(16)}`);
    expect(Array.from(parsed!.key)).toEqual(Array.from(key));
    expect(parseTransferCode("UPMOVE:btr_123:abc")).toBeNull();
    expect(parseTransferCode("https://example.com")).toBeNull();
  });

  it("a backup sealed with the transfer key opens only with it", async () => {
    const { newTransferKey } = await import("@web-console-next/lib/up/backup/transfer");
    const bytes = newTransferKey();
    const { bytes: file } = await make([conversation("c1"), message("m1", "moved")], await rawKey(bytes));
    expect(readPreamble(file).kdf).toBe("raw");
    expect((await readBackup(file, await rawKey(bytes))).records).toHaveLength(2);
    await expect(readBackup(file, await rawKey(newTransferKey()))).rejects.toMatchObject({ reason: "wrong_passphrase" });
  });
});
