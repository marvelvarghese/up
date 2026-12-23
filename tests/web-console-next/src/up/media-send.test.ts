import { ATTACHMENT_MAX_BYTES, AttachmentCache, MAX_ALBUM, openAttachment, validateAttachmentRef, type AttachmentRef } from "@web-console-next/lib/up/attachments";
import { albumCaptions, albumGrid, albumStatus, collapseAlbums } from "@web-console-next/lib/up/media/albums";
import { memoryPendingUploads } from "@web-console-next/lib/up/media/pending-uploads";
import {
  FULL_CROP,
  MIN_CROP,
  PHOTO_MAX_SIDE,
  clampCropRect,
  dragCrop,
  editGeometry,
  isFullCrop,
  photoName,
  rotateClockwise,
  rotateCropClockwise,
  type CropRect,
  type Rotation,
} from "@web-console-next/lib/up/media/photo";
import type { StoredMessage } from "@web-console-next/lib/up/message-store";
import { Messenger } from "@web-console-next/lib/up/messenger";
import { layoutThread } from "@web-console-next/lib/up/thread-layout";
import { decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ApiError, ASHA, BEN, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

// up-media MD-1: an attachment waits in the outbox until it can be uploaded,
// photos sent together are an album, and the geometry of rotate, crop and
// resize. The browser's side (the preview, the canvas) is in
// e2e/media-preview.spec.ts.

afterEach(() => stopAll());

const people = [
  { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" as const },
  { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" as const },
];

function photoBytes(size = 3000, fill = 7): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}

/** A bucket the test can take offline. */
function bucketFor(device: TestDevice) {
  const stored = new Map<string, Uint8Array>();
  const state = { online: true, refuse: 0, calls: 0 };
  device.api.uploadAttachment = async (ciphertext) => {
    state.calls++;
    if (!state.online) throw new TypeError("Failed to fetch");
    if (state.refuse) throw new ApiError(state.refuse, "forbidden", {});
    const id = `att_${(stored.size + 1).toString(16).padStart(32, "0")}`;
    stored.set(id, new Uint8Array(ciphertext));
    return { id };
  };
  return { stored, state };
}

const LOCAL_ID = /^att_[0-9a-f]{32}$/;

describe("MD-1 an attachment picked offline waits in the outbox", () => {
  it("is stored at once, kept as ciphertext, and uploaded and sent when the connection returns", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);

    bucket.state.online = false;
    const image = photoBytes(9000);
    const { message, attachment } = await asha.messenger.sendAttachment(
      conv.id,
      { bytes: image, kind: "image", mime: "image/jpeg", width: 40, height: 30 },
      { caption: "From the train" },
    );
    await settle([asha, ben]);

    // It is in the thread with one clock, under an id this device made up; the server has nothing.
    expect(message.status).toBe("pending");
    expect(attachment.id).toMatch(LOCAL_ID);
    const waiting = (await thread(asha, conv.id)).find((m) => m.id === message.id)!;
    expect(waiting.status).toBe("pending");
    expect(waiting.attachment!.id).toBe(attachment.id);
    expect(bucket.stored.size).toBe(0);
    expect(bucket.state.calls).toBeGreaterThan(0);
    expect(await thread(ben, conv.id)).toEqual([]);
    expect(asha.store.outbox().map((entry) => entry.upload)).toEqual([{ localId: attachment.id }]);

    // What rests on the device is the ciphertext, which opens with the key in the message.
    const kept = (await uploads.get(attachment.id))!;
    expect(kept.messageId).toBe(message.id);
    expect(Buffer.from(kept.ciphertext).includes(Buffer.from(image.subarray(0, 64)))).toBe(false);
    expect(await openAttachment(attachment, kept.ciphertext)).toEqual(image);

    // The connection returns: the outbox uploads, then sends.
    bucket.state.online = true;
    asha.messenger.pump();
    await settle([asha, ben]);

    const sent = (await thread(asha, conv.id)).find((m) => m.id === message.id)!;
    expect(sent.status).not.toBe("pending");
    expect(sent.attachment).toEqual({ ...attachment, id: `att_${"1".padStart(32, "0")}` });
    expect(bucket.stored.size).toBe(1);
    expect(uploads.size).toBe(0);
    expect(asha.store.outbox()).toEqual([]);

    const [received] = await thread(ben, conv.id);
    expect(received!.body).toBe("From the train");
    expect(received!.attachment).toEqual(sent.attachment);
    expect(await openAttachment(received!.attachment!, bucket.stored.get(received!.attachment!.id)!)).toEqual(image);
  });

  it("survives the tab closing: a new messenger over the same stores sends it", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    bucket.state.online = false;
    const { message } = await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "file", mime: "application/pdf", name: "ticket.pdf" });
    await settle([asha]);
    asha.messenger.stop();

    bucket.state.online = true;
    const again = new Messenger({
      userId: ASHA,
      deviceId: asha.deviceId,
      deviceNumber: asha.deviceNumber,
      crypto: asha.crypto,
      api: asha.api,
      store: asha.store,
      now: () => tick(),
      retryDelayMs: () => 5,
      uploads,
    });
    asha.messenger = again;
    again.pump();
    await settle([asha, ben]);

    expect(bucket.stored.size).toBe(1);
    expect(uploads.size).toBe(0);
    const [received] = await thread(ben, conv.id);
    expect(received!.id).toBe(message.id);
    expect(received!.attachment!.name).toBe("ticket.pdf");
    again.stop();
  });

  it("does not hold up a text typed after it", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    bucket.state.online = false; // the bucket alone is unreachable
    await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "image", mime: "image/jpeg" });
    await asha.messenger.sendText(conv.id, "Photo coming");
    await settle([asha, ben]);
    expect((await thread(ben, conv.id)).map((m) => m.body)).toEqual(["Photo coming"]);

    bucket.state.online = true;
    asha.messenger.pump();
    await settle([asha, ben]);
    expect((await thread(ben, conv.id)).map((m) => m.attachment?.kind ?? m.body)).toEqual(expect.arrayContaining(["Photo coming", "image"]));
  });

  it("a refused upload fails the message and keeps the bytes, so Try again can send it", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    bucket.state.refuse = 403;
    const { message } = await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "image", mime: "image/jpeg" });
    await settle([asha, ben]);
    expect((await thread(asha, conv.id))[0]!.status).toBe("failed");
    expect(asha.store.outbox()).toEqual([]);
    expect(uploads.size).toBe(1);
    expect(await thread(ben, conv.id)).toEqual([]);

    bucket.state.refuse = 0;
    await asha.messenger.retry(message.id);
    await settle([asha, ben]);
    expect(bucket.stored.size).toBe(1);
    expect(uploads.size).toBe(0);
    expect((await thread(ben, conv.id))[0]!.attachment!.id).toBe(`att_${"1".padStart(32, "0")}`);
  });

  it("a photo deleted before it could be uploaded is never uploaded", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    bucket.state.online = false;
    const { message } = await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "image", mime: "image/jpeg" });
    await settle([asha]);
    await asha.messenger.deleteForMe(conv.id, message.id);

    bucket.state.online = true;
    asha.messenger.pump();
    await settle([asha, ben]);
    expect(bucket.stored.size).toBe(0);
    expect(uploads.size).toBe(0);
    expect(asha.store.outbox()).toEqual([]);
    expect(await thread(ben, conv.id)).toEqual([]);
  });

  it("a photo deleted while its bytes are on their way up is taken back off the server and never sent", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    const ben = await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);

    // The upload starts and is held on the wire until the test lets it land.
    const plain = asha.api.uploadAttachment!;
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    asha.api.uploadAttachment = async (ciphertext) => {
      started();
      await landed;
      return plain(ciphertext);
    };
    const removed: string[] = [];
    asha.api.deleteAttachment = async (id) => {
      removed.push(id);
      bucket.stored.delete(id);
    };

    const { message } = await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "image", mime: "image/jpeg" });
    await starting;
    await asha.messenger.deleteForMe(conv.id, message.id);
    land();
    await settle([asha, ben]);

    expect(bucket.state.calls).toBe(1);
    expect(removed).toEqual([`att_${"1".padStart(32, "0")}`]);
    expect(bucket.stored.size).toBe(0);
    expect(uploads.size).toBe(0);
    expect(asha.store.outbox()).toEqual([]);
    expect(await thread(asha, conv.id)).toEqual([]);
    expect(await thread(ben, conv.id)).toEqual([]);
  });

  it("forgets kept ciphertext whose message is gone, on the next start", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const old = Date.parse("2026-12-01T00:00:00.000Z");
    await uploads.put({ id: `att_${"9".repeat(32)}`, messageId: "gone", conversationId: "cnv_x", ciphertext: new Uint8Array(64), createdAt: old });
    const asha = await addDevice(server, ASHA, { uploads });
    await settle([asha]);
    asha.messenger.pump();
    await settle([asha]);
    expect(uploads.size).toBe(0);
  });

  it("shows the sender's own photo from what it has, by digest, before and after the upload", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    await addDevice(server, BEN);
    const bucket = bucketFor(asha);
    await settle([asha]);
    const conv = await asha.messenger.openDirect(BEN);
    const downloads: string[] = [];
    const cache = new AttachmentCache(
      async (id) => {
        downloads.push(id);
        return bucket.stored.get(id)!;
      },
      () => "blob:own",
    );
    const { message, attachment } = await asha.messenger.sendAttachment(conv.id, { bytes: photoBytes(), kind: "image", mime: "image/jpeg" });
    cache.seed(attachment.digest, new Blob([photoBytes() as BlobPart]));
    expect(await cache.url(attachment)).toBe("blob:own");
    await settle([asha]);
    const sent = (await thread(asha, conv.id)).find((m) => m.id === message.id)!.attachment!;
    expect(sent.id).not.toBe(attachment.id);
    expect(await cache.url(sent)).toBe("blob:own");
    expect(downloads).toEqual([]);
  });

  it("still refuses a file over 25 MB before anything is stored", async () => {
    const server = new FakeUpServer(people);
    const uploads = memoryPendingUploads();
    const asha = await addDevice(server, ASHA, { uploads });
    await addDevice(server, BEN);
    bucketFor(asha);
    const conv = await asha.messenger.openDirect(BEN);
    await expect(
      asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(ATTACHMENT_MAX_BYTES + 1), kind: "file", mime: "application/zip" }),
    ).rejects.toThrow(/25 MB/);
    expect(uploads.size).toBe(0);
    expect(asha.store.outbox()).toEqual([]);
  });
});

describe("MD-1 albums", () => {
  const ref: AttachmentRef = {
    kind: "image",
    id: `att_${"ab".repeat(16)}`,
    key: Buffer.alloc(32, 7).toString("base64"),
    digest: Buffer.alloc(32, 9).toString("base64"),
    mime: "image/jpeg",
    size: 5000,
    width: 640,
    height: 480,
  };
  const album = { id: "0123456789abcdef", index: 1, count: 3 };

  it("the marker travels inside the encrypted payload", () => {
    const payload: TextPayload = {
      v: 1,
      kind: "text",
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sentAt: "2026-12-23T00:00:00.000Z",
      body: "📷 Photo",
      attachment: { ...ref, album },
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it("a malformed marker is dropped and the photo kept; only photos carry one", () => {
    const bad = [
      { ...album, id: "XYZ" },
      { ...album, id: "0123456789ABCDEF" },
      { ...album, index: 3 },
      { ...album, index: -1 },
      { ...album, index: 1.5 },
      { ...album, count: 1 },
      { ...album, count: MAX_ALBUM + 1 },
      "0123456789abcdef",
      null,
      [],
    ];
    for (const value of bad) {
      const checked = validateAttachmentRef({ ...ref, album: value });
      expect(checked.album).toBeUndefined();
      expect(checked.id).toBe(ref.id);
    }
    expect(validateAttachmentRef({ ...ref, album }).album).toEqual(album);
    expect(validateAttachmentRef({ ...ref, kind: "file", album }).album).toBeUndefined();
  });

  it("three photos sent together arrive in order and fold into one bubble; a text between splits them", async () => {
    const server = new FakeUpServer(people);
    // Each send lands at its own instant, as over a real connection (two in one millisecond would order by id).
    let at = Date.parse("2026-12-10T10:00:00.000Z");
    server.now = () => new Date((at += 1000));
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    bucketFor(asha);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const id = "feedfacefeedface";
    const captions = ["The harbour", undefined, "Last one"];
    for (let index = 0; index < 3; index++) {
      await asha.messenger.sendAttachment(
        conv.id,
        { bytes: photoBytes(3000, index + 1), kind: "image", mime: "image/jpeg", album: { id, index, count: 3 } },
        captions[index] ? { caption: captions[index]! } : undefined,
      );
    }
    await settle([asha, ben]);

    const received = await thread(ben, conv.id);
    expect(received.map((m) => m.attachment?.album)).toEqual([0, 1, 2].map((index) => ({ id, index, count: 3 })));
    expect(new Set(received.map((m) => m.attachment!.id)).size).toBe(3);

    const now = new Date(received[0]!.sortAt);
    const items = collapseAlbums(layoutThread(received, now));
    expect(items.map((item) => item.type)).toEqual(["date", "message"]);
    const bubble = items[1]!;
    if (bubble.type !== "message") throw new Error("not a message");
    expect(bubble.album!.map((m) => m.id)).toEqual(received.map((m) => m.id));
    expect(bubble.message.id).toBe(received[0]!.id);
    expect(bubble.firstOfRun).toBe(true);
    expect(bubble.lastOfRun).toBe(true);
    expect(albumCaptions(bubble.album!, () => "📷 Photo")).toEqual(["The harbour", "Last one"]);

    // Something between two of the photos: two bubbles, the single photo an ordinary one.
    const text: StoredMessage = { ...received[0]!, id: "between", attachment: undefined as never, body: "wait" };
    delete (text as { attachment?: unknown }).attachment;
    const split = collapseAlbums(layoutThread([received[0]!, text, received[1]!, received[2]!], now));
    const albums = split.filter((item) => item.type === "message").map((item) => (item.type === "message" ? (item.album?.length ?? 0) : 0));
    expect(albums).toEqual([0, 0, 2]);
  });

  it("does not fold photos of different albums or senders", () => {
    const message = (id: string, sender: string, albumId: string | null): StoredMessage => ({
      id,
      conversationId: "c",
      sortAt: "2026-12-23T10:00:00.000Z",
      sentAt: "2026-12-23T10:00:00.000Z",
      kind: "text",
      senderUserId: sender,
      mine: sender === ASHA,
      body: "📷 Photo",
      attachment: { ...ref, ...(albumId ? { album: { id: albumId, index: 0, count: 2 } } : {}) },
    });
    const items = collapseAlbums(
      layoutThread(
        [message("1", ASHA, "aaaaaaaaaaaaaaaa"), message("2", ASHA, "bbbbbbbbbbbbbbbb"), message("3", BEN, "bbbbbbbbbbbbbbbb"), message("4", BEN, null)],
        new Date("2026-12-23T12:00:00.000Z"),
      ),
    );
    expect(items.filter((item) => item.type === "message" && item.album)).toEqual([]);
    expect(items).toHaveLength(5);
  });

  it("lays out two, three, four and more photos", () => {
    expect(albumGrid(2)).toEqual({ columns: 2, shown: 2, more: 0, wideFirst: false });
    expect(albumGrid(3)).toEqual({ columns: 2, shown: 3, more: 0, wideFirst: true });
    expect(albumGrid(4)).toEqual({ columns: 2, shown: 4, more: 0, wideFirst: false });
    expect(albumGrid(9)).toEqual({ columns: 2, shown: 4, more: 5, wideFirst: false });
  });

  it("an album is as far along as its slowest photo", () => {
    const m = (status: StoredMessage["status"]) => ({ status }) as StoredMessage;
    expect(albumStatus([m("read"), m("sent"), m("delivered")])).toBe("sent");
    expect(albumStatus([m("read"), m("pending"), m("failed")])).toBe("failed");
    expect(albumStatus([m(undefined)])).toBeUndefined();
  });
});

describe("MD-1 photo geometry", () => {
  it("resizes to at most 2048 on the longer side and never enlarges", () => {
    expect(PHOTO_MAX_SIDE).toBe(2048);
    expect(editGeometry(4000, 3000, { rotation: 0, crop: null }, PHOTO_MAX_SIDE)).toMatchObject({ sx: 0, sy: 0, sw: 4000, sh: 3000, width: 2048, height: 1536 });
    expect(editGeometry(3000, 4000, { rotation: 0, crop: null }, PHOTO_MAX_SIDE)).toMatchObject({ width: 1536, height: 2048 });
    expect(editGeometry(800, 600, { rotation: 0, crop: null }, PHOTO_MAX_SIDE)).toMatchObject({ width: 800, height: 600 });
  });

  it("a quarter turn swaps the sides", () => {
    for (const rotation of [90, 270] as const) {
      expect(editGeometry(4000, 3000, { rotation, crop: null }, 2048)).toMatchObject({ sw: 4000, sh: 3000, drawWidth: 2048, drawHeight: 1536, width: 1536, height: 2048 });
    }
    expect(editGeometry(4000, 3000, { rotation: 180, crop: null }, 2048)).toMatchObject({ width: 2048, height: 1536 });
    expect([0, 90, 180, 270].map((r) => rotateClockwise(r as Rotation))).toEqual([90, 180, 270, 0]);
  });

  it("takes a crop made on the turned picture back to the original's pixels", () => {
    // The left tenth of the picture as seen.
    const crop: CropRect = { x: 0, y: 0, width: 0.1, height: 1 };
    expect(editGeometry(1000, 500, { rotation: 0, crop }, 4096)).toMatchObject({ sx: 0, sy: 0, sw: 100, sh: 500, width: 100, height: 500 });
    // Turned clockwise, the seen picture's left edge is the original's bottom edge.
    expect(editGeometry(1000, 500, { rotation: 90, crop }, 4096)).toMatchObject({ sx: 0, sy: 450, sw: 1000, sh: 50, width: 50, height: 1000 });
    // Upside down: the original's right edge.
    expect(editGeometry(1000, 500, { rotation: 180, crop }, 4096)).toMatchObject({ sx: 900, sy: 0, sw: 100, sh: 500 });
    // Turned anticlockwise: the original's top edge.
    expect(editGeometry(1000, 500, { rotation: 270, crop }, 4096)).toMatchObject({ sx: 0, sy: 0, sw: 1000, sh: 50, width: 50, height: 1000 });
  });

  it("rotating after cropping keeps the same part of the picture", () => {
    let crop: CropRect = { x: 0.2, y: 0.1, width: 0.5, height: 0.3 };
    let rotation: Rotation = 0;
    const source = (r: Rotation, c: CropRect) => {
      const { sx, sy, sw, sh } = editGeometry(2000, 1000, { rotation: r, crop: c }, 8192);
      return [sx, sy, sw, sh];
    };
    const first = source(rotation, crop);
    for (let turn = 0; turn < 4; turn++) {
      crop = rotateCropClockwise(crop);
      rotation = rotateClockwise(rotation);
      expect(source(rotation, crop)).toEqual(first);
    }
    expect(rotation).toBe(0);
  });

  it("a crop stays inside the picture and above the smallest size", () => {
    expect(clampCropRect({ x: -1, y: 0.9, width: 0.5, height: 0.5 })).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 });
    expect(clampCropRect({ x: 0.5, y: 0.5, width: 0, height: 9 })).toEqual({ x: 0.5, y: 0, width: MIN_CROP, height: 1 });
    expect(isFullCrop(null)).toBe(true);
    expect(isFullCrop(FULL_CROP)).toBe(true);
    expect(isFullCrop({ x: 0, y: 0, width: 0.9, height: 1 })).toBe(false);
  });

  it("dragging a corner moves two edges, and the frame as a whole moves without changing size", () => {
    const rect: CropRect = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    const close = (a: CropRect, b: CropRect) => (["x", "y", "width", "height"] as const).forEach((k) => expect(a[k]).toBeCloseTo(b[k], 10));
    close(dragCrop(rect, "se", 0.1, 0.2), { x: 0.25, y: 0.25, width: 0.6, height: 0.7 });
    close(dragCrop(rect, "nw", 0.1, -0.1), { x: 0.35, y: 0.15, width: 0.4, height: 0.6 });
    close(dragCrop(rect, "ne", 9, -9), { x: 0.25, y: 0, width: 0.75, height: 0.75 });
    // A corner cannot cross the opposite one.
    close(dragCrop(rect, "sw", 9, -9), { x: 0.75 - MIN_CROP, y: 0.25, width: MIN_CROP, height: MIN_CROP });
    close(dragCrop(rect, "move", 9, -0.1), { x: 0.5, y: 0.15, width: 0.5, height: 0.5 });
  });

  it("names the re-encoded photo for what it is", () => {
    expect(photoName("IMG_0042.HEIC")).toBe("IMG_0042.jpg");
    expect(photoName("holiday.final.png")).toBe("holiday.final.jpg");
    expect(photoName("scan")).toBe("scan.jpg");
    expect(photoName(undefined)).toBeUndefined();
  });
});
