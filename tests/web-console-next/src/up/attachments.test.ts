import {
  ATTACHMENT_MAX_BYTES,
  AttachmentCache,
  AttachmentError,
  attachmentLabel,
  THUMBNAIL_MAX_BYTES,
  isThumbnail,
  makeThumbnail,
  openAttachment,
  sealAttachment,
  thumbnailUrl,
  validateAttachmentRef,
  type AttachmentRef,
} from "@web-console-next/lib/up/attachments";
import { WireError, decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { previewOf } from "@web-console-next/lib/up/message-store";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread, tick } from "./chat-harness";

// UP5: encrypted attachments in the browser — sealing, the wire reference, and
// a photo sent from one member to another through the real Messenger, with a
// fake bucket that keeps exactly the bytes it was given.

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function fakePng(size = 3000): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_MAGIC);
  for (let i = 4; i < size; i++) bytes[i] = i % 251;
  return bytes;
}

afterEach(() => stopAll());

describe("UP5 attachment sealing", () => {
  it("round-trips, pads the ciphertext to 4 KiB, and the stored bytes do not read as the image", async () => {
    const image = fakePng(5000);
    const sealed = await sealAttachment(image);
    expect(sealed.ciphertext.byteLength).toBe(12 + 8192 + 16);
    expect([...sealed.ciphertext.subarray(0, 4)]).not.toEqual(PNG_MAGIC);
    expect(Buffer.from(sealed.ciphertext).includes(Buffer.from(image.subarray(0, 64)))).toBe(false);
    expect(await openAttachment(sealed, sealed.ciphertext)).toEqual(image);
  });

  it("uses a fresh key every time", async () => {
    const a = await sealAttachment(fakePng());
    const b = await sealAttachment(fakePng());
    expect(a.key).not.toBe(b.key);
    expect(a.digest).not.toBe(b.digest);
  });

  it("refuses a swapped or altered object before decrypting it", async () => {
    const one = await sealAttachment(fakePng());
    const two = await sealAttachment(fakePng());
    await expect(openAttachment(one, two.ciphertext)).rejects.toThrow(AttachmentError);
    const altered = new Uint8Array(one.ciphertext);
    altered[40] = altered[40]! ^ 1;
    await expect(openAttachment(one, altered)).rejects.toThrow(AttachmentError);
  });

  it("refuses a file over 25 MB before sealing it", async () => {
    await expect(sealAttachment(new Uint8Array(ATTACHMENT_MAX_BYTES + 1))).rejects.toThrow(/25 MB/);
  });
});

describe("UP5 wire reference", () => {
  const ref: AttachmentRef = {
    kind: "image",
    id: `att_${"ab".repeat(16)}`,
    key: Buffer.alloc(32, 7).toString("base64"),
    digest: Buffer.alloc(32, 9).toString("base64"),
    mime: "image/png",
    size: 5000,
    width: 640,
    height: 480,
  };
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-11T00:00:00.000Z",
  };

  it("round-trips a text payload carrying an attachment", () => {
    const payload: TextPayload = { ...base, kind: "text", body: attachmentLabel(ref), attachment: ref };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it("refuses a malformed reference", () => {
    for (const bad of [{ ...ref, id: "att_x" }, { ...ref, key: "short" }, { ...ref, kind: "image", mime: "text/html" }, { ...ref, size: 0 }, { ...ref, name: "../etc" }]) {
      const payload = { ...base, kind: "text", body: "x", attachment: bad } as unknown as TextPayload;
      expect(() => decodePayload(encodePayload(payload))).toThrow(WireError);
    }
    expect(() => validateAttachmentRef({ ...ref, kind: "voice", mime: "audio/webm", durationMs: 30_000 })).not.toThrow();
  });

  it("previews by kind, with the caption after the icon", () => {
    const message = { id: "x", conversationId: "c", sortAt: "", kind: "text" as const, senderUserId: ASHA, mine: true, sentAt: "" };
    expect(previewOf({ ...message, body: "📷 Photo", attachment: ref }, () => "")).toBe("📷 Photo");
    expect(previewOf({ ...message, body: "Sunset", attachment: ref }, () => "")).toBe("📷 Sunset");
    expect(attachmentLabel({ kind: "voice", durationMs: 30_000 })).toBe("🎤 Voice message (0:30)");
  });
});

describe("UP5 sending a photo and a voice note", () => {
  it("delivers the reference end to end; the recipient opens exactly the file that was sent", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const bucket = new Map<string, Uint8Array>();
    let next = 0;
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    asha.api.uploadAttachment = async (ciphertext) => {
      const id = `att_${(++next).toString(16).padStart(32, "0")}`;
      bucket.set(id, new Uint8Array(ciphertext));
      return { id };
    };
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    const image = fakePng(9000);
    const queued = await asha.messenger.sendAttachment(
      conv.id,
      { bytes: image, kind: "image", mime: "image/png", width: 30, height: 20 },
      { caption: "The view" },
    );
    const voice = new Uint8Array(30_000).fill(3);
    await asha.messenger.sendAttachment(conv.id, { bytes: voice, kind: "voice", mime: "audio/webm", durationMs: 30_000 });
    await settle([asha, ben]);

    // The message carries the server's id once the outbox has uploaded the file (up-media MD-1).
    const attachment = (await thread(asha, conv.id)).find((m) => m.id === queued.message.id)!.attachment!;
    expect(attachment).toEqual({ ...queued.attachment, id: `att_${"1".padStart(32, "0")}` });

    // The server holds bytes that are not the image.
    const stored = bucket.get(attachment.id)!;
    expect([...stored.subarray(0, 4)]).not.toEqual(PNG_MAGIC);

    const received = await thread(ben, conv.id);
    const photo = received.find((m) => m.attachment?.kind === "image")!;
    expect(photo.body).toBe("The view");
    expect(photo.attachment).toEqual(attachment);
    const note = received.find((m) => m.attachment?.kind === "voice")!;
    expect(note.attachment!.durationMs).toBe(30_000);

    // Ben's browser downloads the ciphertext and opens the very same file.
    const blobs: Blob[] = [];
    const cache = new AttachmentCache(
      async (id) => bucket.get(id)!,
      (blob) => {
        blobs.push(blob);
        return `blob:${blobs.length}`;
      },
    );
    await cache.url(photo.attachment!);
    await cache.url(note.attachment!);
    expect(new Uint8Array(await blobs[0]!.arrayBuffer())).toEqual(image);
    expect(blobs[0]!.type).toBe("image/png");
    expect(new Uint8Array(await blobs[1]!.arrayBuffer())).toEqual(voice);
  });

  it("stores nothing when the file is too large to send", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    await addDevice(server, BEN);
    let uploads = 0;
    asha.api.uploadAttachment = async () => {
      uploads++;
      return { id: `att_${"ab".repeat(16)}` };
    };
    const conv = await asha.messenger.openDirect(BEN);
    await expect(
      asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(ATTACHMENT_MAX_BYTES + 1), kind: "file", mime: "application/zip" }),
    ).rejects.toThrow(/25 MB/);
    await settle([asha]);
    expect(await thread(asha, conv.id)).toEqual([]);
    expect(uploads).toBe(0);
  });
});

describe("UP-20 an expired photo is deleted from the server", () => {
  it("the sender's device deletes its own attachment when the disappearing message expires; the recipient's does not try", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const bucket = new Map<string, Uint8Array>();
    asha.api.uploadAttachment = async (ciphertext) => {
      const id = `att_${(bucket.size + 1).toString(16).padStart(32, "0")}`;
      bucket.set(id, new Uint8Array(ciphertext));
      return { id };
    };
    const deletes: { by: string; id: string }[] = [];
    let failNext = 1; // the first try fails (offline): the next sweep retries
    asha.api.deleteAttachment = async (id) => {
      deletes.push({ by: ASHA, id });
      if (failNext-- > 0) throw Object.assign(new Error("offline"), { status: 0 });
      bucket.delete(id);
    };
    ben.api.deleteAttachment = async (id) => {
      deletes.push({ by: BEN, id });
      throw Object.assign(new Error("not_found"), { status: 404 });
    };

    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.setDisappearing(conv.id, 30);
    const kept = await asha.messenger.sendAttachment(conv.id, { bytes: fakePng(), kind: "image", mime: "image/png" });
    await settle([asha, ben]);
    expect(bucket.size).toBe(1);
    // The id the server gave, which the stored message carries now.
    kept.attachment = (await thread(asha, conv.id)).find((m) => m.id === kept.message.id)!.attachment!;
    expect(bucket.has(kept.attachment.id)).toBe(true);

    // Not yet expired: nothing is deleted.
    await asha.messenger.pruneExpired();
    expect(deletes).toEqual([]);

    for (let i = 0; i < 60; i++) tick();
    await asha.messenger.pruneExpired();
    await ben.messenger.pruneExpired();
    expect(await thread(asha, conv.id)).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: kept.message.id })]));
    expect(deletes).toEqual([{ by: ASHA, id: kept.attachment.id }]);
    expect(bucket.size).toBe(1); // that try failed

    await asha.messenger.pruneExpired();
    expect(deletes).toEqual([
      { by: ASHA, id: kept.attachment.id },
      { by: ASHA, id: kept.attachment.id },
    ]);
    expect(bucket.size).toBe(0);

    // Done: later sweeps do not ask again.
    await asha.messenger.pruneExpired();
    expect(deletes).toHaveLength(2);
  });
});

describe("UP-20 photo previews", () => {
  const jpeg = (size: number) => {
    const bytes = Buffer.alloc(size, 0x11);
    bytes.set([0xff, 0xd8, 0xff, 0xe0]);
    return bytes;
  };
  const webp = (size: number) => {
    const bytes = Buffer.alloc(size, 0x22);
    bytes.write("RIFF", 0, "ascii");
    bytes.write("WEBP", 8, "ascii");
    return bytes;
  };
  const ref: AttachmentRef = {
    kind: "image",
    id: `att_${"cd".repeat(16)}`,
    key: Buffer.alloc(32, 7).toString("base64"),
    digest: Buffer.alloc(32, 9).toString("base64"),
    mime: "image/jpeg",
    size: 2_000_000,
    width: 4000,
    height: 3000,
  };

  it("keeps a JPEG or WebP preview of up to 16 KiB, and it shows as a data: URL", () => {
    for (const bytes of [jpeg(THUMBNAIL_MAX_BYTES), webp(9000)]) {
      const thumbnail = bytes.toString("base64");
      expect(validateAttachmentRef({ ...ref, thumbnail }).thumbnail).toBe(thumbnail);
    }
    expect(thumbnailUrl(jpeg(100).toString("base64"))).toMatch(/^data:image\/jpeg;base64,/);
    expect(thumbnailUrl(webp(100).toString("base64"))).toMatch(/^data:image\/webp;base64,/);
  });

  it("drops a preview that is too big, not a picture, not base64, or on something other than a photo, and keeps the message", () => {
    const bad = [
      jpeg(THUMBNAIL_MAX_BYTES + 1).toString("base64"),
      Buffer.from("<svg onload=alert(1)>").toString("base64"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64"),
      "not base64!!",
      "",
    ];
    for (const thumbnail of bad) {
      expect(isThumbnail(thumbnail)).toBe(false);
      const checked = validateAttachmentRef({ ...ref, thumbnail });
      expect(checked.thumbnail).toBeUndefined();
      expect(checked.id).toBe(ref.id);
    }
    const voice = validateAttachmentRef({ ...ref, kind: "voice", mime: "audio/webm", thumbnail: jpeg(100).toString("base64") });
    expect(voice.thumbnail).toBeUndefined();
  });

  it("travels inside the encrypted text payload", () => {
    const withPreview = { ...ref, thumbnail: jpeg(8000).toString("base64") };
    const payload: TextPayload = {
      v: 1,
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sentAt: "2026-12-11T00:00:00.000Z",
      kind: "text",
      body: "📷 Photo",
      attachment: withPreview,
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it("makes the largest preview that fits, stepping size and quality down; none when nothing fits", async () => {
    const tried: string[] = [];
    const encode = async (size: number, quality: number, type: "image/webp" | "image/jpeg") => {
      tried.push(`${size}@${quality}`);
      // Bytes shrink with size and quality; this one fits at 200 px.
      const length = Math.round(size * size * quality * 0.4);
      const body = type === "image/webp" ? webp(Math.max(12, length)) : jpeg(Math.max(4, length));
      return new Blob([body], { type });
    };
    const thumbnail = await makeThumbnail(encode);
    expect(thumbnail).toBeDefined();
    expect(isThumbnail(thumbnail!)).toBe(true);
    expect(Buffer.from(thumbnail!, "base64").length).toBeLessThanOrEqual(THUMBNAIL_MAX_BYTES);
    expect(tried[0]).toBe("320@0.86");

    const huge = async (_size: number, _quality: number, type: "image/webp" | "image/jpeg") =>
      new Blob([jpeg(THUMBNAIL_MAX_BYTES * 4)], { type });
    expect(await makeThumbnail(huge)).toBeUndefined();
  });

  it("goes with the photo to the recipient", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    asha.api.uploadAttachment = async () => ({ id: `att_${"ef".repeat(16)}` });
    const conv = await asha.messenger.openDirect(BEN);
    const thumbnail = jpeg(12_000).toString("base64");
    await asha.messenger.sendAttachment(conv.id, { bytes: fakePng(), kind: "image", mime: "image/png", width: 30, height: 20, thumbnail });
    await settle([asha, ben]);
    const [photo] = await thread(ben, conv.id);
    expect(photo?.attachment?.thumbnail).toBe(thumbnail);
  });
});

