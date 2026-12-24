import { sealAttachment, openAttachment, type AttachmentRef } from "@web-console-next/lib/up/attachments";
import { BackupError, rawKey, readBackup, readBackupStream, writeBackup, type BackupRecord } from "@web-console-next/lib/up/backup/format";
import { ATTACHMENT_PART_BYTES, AttachmentAssembler, attachmentParts, attachmentTotals } from "@web-console-next/lib/up/backup/history";
import { memoryKeptMedia } from "@web-console-next/lib/up/media/kept-media";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread, type TestDevice } from "./chat-harness";

// up-media MD-7: a backup can carry the photos and files, written and read a
// piece at a time, and a restore puts them on the device so they open with
// no server. The screens are in e2e/media-backup.spec.ts.

afterEach(() => stopAll());

const people = [
  { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" as const },
  { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" as const },
];

const key = () => rawKey(new Uint8Array(32).fill(9));
const salt = new Uint8Array(16).fill(1);

/** Bytes that do not compress or repeat, so a mix-up of pieces would show. */
function noise(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed || 1;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x >>> 16;
  }
  return out;
}

/** Asha and Ben, with a bucket; Asha has sent a small photo, a 1.6 MB file and a text. */
async function exchange() {
  const server = new FakeUpServer(people);
  // Each send lands at its own instant, as over a real connection (two in one millisecond would order by id).
  let at = Date.parse("2026-12-10T10:00:00.000Z");
  server.now = () => new Date((at += 1000));
  const asha = await addDevice(server, ASHA);
  const ben = await addDevice(server, BEN);
  const bucket = new Map<string, Uint8Array>();
  asha.api.uploadAttachment = async (ciphertext) => {
    const id = `att_${(bucket.size + 1).toString(16).padStart(32, "0")}`;
    bucket.set(id, new Uint8Array(ciphertext));
    return { id };
  };
  await settle([asha, ben]);
  const conv = await asha.messenger.openDirect(BEN);
  const photo = noise(9000, 3);
  const file = noise(1_600_000, 7);
  await asha.messenger.sendAttachment(conv.id, { bytes: photo, kind: "image", mime: "image/jpeg", width: 40, height: 30 }, { caption: "The harbour" });
  // An upload finishes in its own time, so a later text can reach the server first; wait for each to land.
  await settle([asha, ben]);
  await asha.messenger.sendAttachment(conv.id, { bytes: file, kind: "file", mime: "application/zip", name: "plans.zip" });
  await settle([asha, ben]);
  await asha.messenger.sendText(conv.id, "That's all of it");
  await settle([asha, ben]);
  return { server, asha, ben, bucket, conv, photo, file };
}

async function backUp(device: TestDevice, fetchAttachment?: (ref: AttachmentRef) => Promise<Uint8Array | null>) {
  const pieces: Uint8Array[] = [];
  const progress: { written: number; missing: number }[] = [];
  const summary = await writeBackup(
    { key: await key(), kdf: "raw", salt, header: { userId: device.userId, createdAt: "2026-12-23T00:00:00.000Z", app: "up", includesAttachments: Boolean(fetchAttachment) } },
    device.messenger.backupHistory(fetchAttachment ? { attachment: fetchAttachment, onAttachment: (now) => progress.push({ written: now.written, missing: now.missing }) } : undefined),
    (piece) => void pieces.push(piece),
  );
  return { pieces, summary, progress, file: new Blob(pieces as BlobPart[]) };
}

describe("MD-7 photos and files inside a backup", () => {
  it("writes each attachment's ciphertext after its message, in pieces, and never a unit much over a megabyte", async () => {
    const { ben, bucket } = await exchange();
    const fetched: string[] = [];
    const { pieces, summary, progress, file } = await backUp(ben, async (ref) => {
      fetched.push(ref.id);
      return bucket.get(ref.id) ?? null;
    });
    expect(summary).toEqual({ conversations: 1, messages: 3, attachments: 2 });
    expect(fetched).toHaveLength(2);
    expect(progress[progress.length - 1]).toEqual({ written: 2, missing: 0 });
    // Streamed: the 1.6 MB file did not become one 2 MB unit.
    expect(pieces.length).toBeGreaterThan(4);
    expect(Math.max(...pieces.map((piece) => piece.byteLength))).toBeLessThan(1.8 * 1024 * 1024);
    expect(ATTACHMENT_PART_BYTES).toBe(512 * 1024);

    // What is in the file is ciphertext under the backup's key: neither the photo nor its attachment ciphertext shows.
    const whole = Buffer.from(await file.arrayBuffer());
    for (const stored of bucket.values()) expect(whole.includes(Buffer.from(stored.subarray(12, 76)))).toBe(false);

    const order: string[] = [];
    const { header } = await readBackupStream(file, await key(), (record) => void order.push(record.t === "attachment" ? `attachment ${Number(record.v.part) + 1}/${String(record.v.of)}` : record.t));
    expect(header.includesAttachments).toBe(true);
    expect(order[0]).toBe("conversation");
    expect(order.filter((line) => line === "message")).toHaveLength(3);
    // Each attachment's pieces are together, in order, straight after a message.
    const joined = order.join(" | ");
    expect(joined).toContain("message | attachment 1/1");
    expect(joined).toContain("message | attachment 1/4 | attachment 2/4 | attachment 3/4 | attachment 4/4");
    expect(order.filter((line) => line.startsWith("attachment"))).toHaveLength(5);
  });

  it("a restore puts them on the device, and every one opens with its message's key and no server", async () => {
    const { ben, bucket, conv, photo, file } = await exchange();
    const backup = await backUp(ben, async (ref) => bucket.get(ref.id) ?? null);

    // A new device for Ben, and a server that no longer has the files.
    const server2 = new FakeUpServer(people);
    const fresh = await addDevice(server2, BEN);
    bucket.clear();
    const kept = memoryKeptMedia();
    const records: BackupRecord[] = [];
    const assembler = new AttachmentAssembler();
    await readBackupStream(backup.file, await key(), async (record) => {
      if (record.t !== "attachment") return void records.push(record);
      const whole = assembler.add(record.v);
      if (whole) await kept.put(whole.id, whole.bytes);
    });
    const outcome = await fresh.messenger.restoreBackup(records);
    expect(outcome).toEqual({ conversationsAdded: 1, messagesAdded: 3, skipped: 0 });

    const restored = await thread(fresh, conv.id);
    const withFiles = restored.filter((message) => message.attachment);
    expect(withFiles).toHaveLength(2);
    const opened: Uint8Array[] = [];
    for (const message of withFiles) {
      const ciphertext = (await kept.get(message.attachment!.id))!;
      opened.push(await openAttachment(message.attachment!, ciphertext));
    }
    expect(opened[0]).toEqual(photo);
    expect(opened[1]).toEqual(file);
    expect(restored[0]!.body).toBe("The harbour");
  });

  it("a backup without media is as before, and restores as before", async () => {
    const { ben, conv } = await exchange();
    const { summary, file } = await backUp(ben);
    expect(summary).toEqual({ conversations: 1, messages: 3 });
    const seen: string[] = [];
    const { header } = await readBackupStream(file, await key(), (record) => void seen.push(record.t));
    expect(header.includesAttachments).toBe(false);
    expect(seen).toEqual(["conversation", "message", "message", "message"]);

    const whole = await readBackup(new Uint8Array(await file.arrayBuffer()), await key());
    const fresh = await addDevice(new FakeUpServer(people), BEN);
    expect(await fresh.messenger.restoreBackup(whole.records)).toEqual({ conversationsAdded: 1, messagesAdded: 3, skipped: 0 });
    expect((await thread(fresh, conv.id)).filter((message) => message.attachment)).toHaveLength(2);
  });

  it("a reader that takes the file whole (the device-to-device transfer) passes the photos over and keeps the history", async () => {
    const { ben, bucket } = await exchange();
    const { file } = await backUp(ben, async (ref) => bucket.get(ref.id) ?? null);
    const whole = await readBackup(new Uint8Array(await file.arrayBuffer()), await key());
    expect(whole.records.map((record) => record.t)).toEqual(["conversation", "message", "message", "message"]);
    expect(whole.summary.attachments).toBe(2);
  });

  it("an attachment that cannot be fetched any more is left out and counted; the message is kept", async () => {
    const { ben, bucket } = await exchange();
    const [firstId] = [...bucket.keys()];
    const { summary, progress, file } = await backUp(ben, async (ref) => {
      if (ref.id === firstId) return null;
      if (ref.kind === "file") throw new Error("offline");
      return bucket.get(ref.id) ?? null;
    });
    expect(summary).toEqual({ conversations: 1, messages: 3 });
    expect(progress[progress.length - 1]).toEqual({ written: 0, missing: 2 });
    const seen: string[] = [];
    await readBackupStream(file, await key(), (record) => void seen.push(record.t));
    expect(seen.filter((t) => t === "attachment")).toEqual([]);
  });

  it("an attachment two messages share is written once", async () => {
    const { ben, bucket } = await exchange();
    const shared = (await thread(ben, [...ben.store.conversations()][0]!.id)).find((message) => message.attachment)!;
    await ben.store.commit({ messages: [{ ...shared, id: "forwarded-copy", sortAt: new Date(Date.parse(shared.sortAt) + 1).toISOString() }] });
    const fetched: string[] = [];
    const { summary } = await backUp(ben, async (ref) => {
      fetched.push(ref.id);
      return bucket.get(ref.id) ?? null;
    });
    expect(summary).toEqual({ conversations: 1, messages: 4, attachments: 2 });
    expect(fetched).toHaveLength(2);
    expect(await attachmentTotals(ben.store)).toEqual({ count: 2, bytes: 9000 + 1_600_000 });
  });

  it("a wrong key fails at the header; a cut-off or altered file fails where it is damaged", async () => {
    const { ben, bucket } = await exchange();
    const { file } = await backUp(ben, async (ref) => bucket.get(ref.id) ?? null);
    const handed: string[] = [];
    await expect(readBackupStream(file, await rawKey(new Uint8Array(32).fill(1)), (record) => void handed.push(record.t))).rejects.toMatchObject({ reason: "wrong_passphrase" });
    expect(handed).toEqual([]);

    await expect(readBackupStream(file.slice(0, file.size - 40), await key(), () => undefined)).rejects.toMatchObject({ reason: "cut_off" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes[bytes.length - 200] = bytes[bytes.length - 200]! ^ 1;
    await expect(readBackupStream(new Blob([bytes]), await key(), () => undefined)).rejects.toBeInstanceOf(BackupError);
    // The whole-file reader returns nothing from a damaged file, as before.
    await expect(readBackup(bytes, await key())).rejects.toBeInstanceOf(BackupError);
    await expect(readBackupStream(new Blob([new Uint8Array(40)]), await key(), () => undefined)).rejects.toMatchObject({ reason: "not_a_backup" });
  });

  it("the header can stop a restore before anything is handed over", async () => {
    const { ben, bucket } = await exchange();
    const { file } = await backUp(ben, async (ref) => bucket.get(ref.id) ?? null);
    const handed: string[] = [];
    await expect(
      readBackupStream(file, await key(), (record) => void handed.push(record.t), (header) => {
        if (header.userId !== ASHA) throw new BackupError("not_a_backup", "This backup belongs to another Up account.");
      }),
    ).rejects.toThrow("another Up account");
    expect(handed).toEqual([]);
  });
});

describe("MD-7 putting an attachment's pieces back together", () => {
  const id = `att_${"ab".repeat(16)}`;
  const parts = (bytes: Uint8Array, as = id) => [...attachmentParts(as, bytes)].map((record) => record.v as unknown as { id: string; part: number; of: number; bytes: string });

  it("cuts into 512 KiB pieces and joins them back exactly", async () => {
    const sealed = (await sealAttachment(noise(1_300_000, 5))).ciphertext;
    const pieces = parts(sealed);
    expect(pieces.map((piece) => [piece.part, piece.of])).toEqual([[0, 3], [1, 3], [2, 3]]);
    const assembler = new AttachmentAssembler();
    expect(assembler.add(pieces[0]!)).toBeNull();
    expect(assembler.add(pieces[1]!)).toBeNull();
    expect(assembler.add(pieces[2]!)).toEqual({ id, bytes: sealed });
    expect(parts(new Uint8Array([1, 2, 3]))).toHaveLength(1);
  });

  it("drops an attachment whose pieces are out of order, mixed with another's, malformed or too many; the next one is still read", () => {
    const a = parts(noise(1_200_000, 1));
    const other = `att_${"cd".repeat(16)}`;
    const b = parts(noise(700_000, 2), other);
    const good = parts(new Uint8Array([9, 9, 9]), `att_${"ef".repeat(16)}`);
    const cases = [
      [a[0]!, a[2]!],
      [a[1]!, a[2]!],
      [a[0]!, b[1]!],
      [a[0]!, { ...a[1]!, of: 9 }],
      [{ ...a[0]!, id: "../../etc/passwd" }],
      [{ ...a[0]!, bytes: "not base64 !!" }],
      [{ ...a[0]!, part: -1 }],
      [{ ...a[0]!, of: 0 }],
      [{ ...a[0]!, bytes: Buffer.alloc(ATTACHMENT_PART_BYTES + 1).toString("base64") }],
    ];
    for (const pieces of cases) {
      const assembler = new AttachmentAssembler();
      for (const piece of pieces) expect(assembler.add(piece as never)).toBeNull();
      expect(assembler.add(good[0]!)).toEqual({ id: `att_${"ef".repeat(16)}`, bytes: new Uint8Array([9, 9, 9]) });
    }
    // More than an attachment can be: refused part-way, not gathered to the end.
    const assembler = new AttachmentAssembler();
    const big = Buffer.alloc(ATTACHMENT_PART_BYTES, 1).toString("base64");
    let completed = 0;
    for (let part = 0; part < 60; part++) if (assembler.add({ id, part, of: 60, bytes: big })) completed++;
    expect(completed).toBe(0);
  });
});
