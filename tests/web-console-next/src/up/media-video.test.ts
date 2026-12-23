import { MAX_VIDEO_MS, attachmentLabel, isVideo, validateAttachmentRef, type AttachmentRef } from "@web-console-next/lib/up/attachments";
import { POSTER_AT_SECONDS, posterSize, posterTime } from "@web-console-next/lib/up/media/video";
import { previewOf } from "@web-console-next/lib/up/message-store";
import { decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";

// up-media MD-3: a video is a file with a marker, so a client that does not
// know the marker still has a file to download. The player is in
// e2e/media-video.spec.ts.

afterEach(() => stopAll());

const jpeg = (size: number) => {
  const bytes = Buffer.alloc(size, 0x11);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes.toString("base64");
};

const ref: AttachmentRef = {
  kind: "file",
  id: `att_${"ab".repeat(16)}`,
  key: Buffer.alloc(32, 7).toString("base64"),
  digest: Buffer.alloc(32, 9).toString("base64"),
  mime: "video/mp4",
  name: "pier.mp4",
  size: 4_000_000,
  width: 1280,
  height: 720,
  thumbnail: jpeg(9000),
  video: { durationMs: 12_000 },
};

describe("MD-3 the video marker", () => {
  it("keeps a video's length, size and first frame, and travels inside the encrypted payload", () => {
    const checked = validateAttachmentRef(ref);
    expect(checked).toEqual(ref);
    expect(isVideo(checked)).toBe(true);
    const payload: TextPayload = {
      v: 1,
      kind: "text",
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sentAt: "2026-12-23T00:00:00.000Z",
      body: attachmentLabel(ref),
      attachment: ref,
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it("is a kind every client already accepts: a file", () => {
    // What a client from before MD-3 keeps of it: the file, its name, type and size.
    expect(ref.kind).toBe("file");
    const older: AttachmentRef = { ...ref };
    delete older.video;
    delete older.thumbnail;
    expect(validateAttachmentRef(older)).toEqual(older);
    expect(isVideo(validateAttachmentRef(older))).toBe(false);
  });

  it("a malformed marker is dropped and the file kept; only video files carry one", () => {
    for (const video of [{ durationMs: -1 }, { durationMs: 1.5 }, { durationMs: MAX_VIDEO_MS + 1 }, { durationMs: "12" }, {}, "yes", 12, [], null]) {
      const checked = validateAttachmentRef({ ...ref, video });
      expect(checked.video).toBeUndefined();
      // Without the marker it is an ordinary file, which carries no preview.
      expect(checked.thumbnail).toBeUndefined();
      expect(checked.id).toBe(ref.id);
    }
    expect(validateAttachmentRef({ ...ref, mime: "application/pdf" }).video).toBeUndefined();
    expect(validateAttachmentRef({ ...ref, kind: "image", mime: "image/jpeg" }).video).toBeUndefined();
    expect(validateAttachmentRef({ ...ref, kind: "voice", mime: "audio/webm" }).video).toBeUndefined();
    // A long film is still a video; a length of zero means "not known".
    expect(validateAttachmentRef({ ...ref, video: { durationMs: 3 * 60 * 60 * 1000 } }).video).toEqual({ durationMs: 10_800_000 });
    expect(validateAttachmentRef({ ...ref, video: { durationMs: 0 } }).video).toEqual({ durationMs: 0 });
  });

  it("is labelled as a video in the chat list, with the caption after the icon", () => {
    expect(attachmentLabel(ref)).toBe("🎥 Video (0:12)");
    expect(attachmentLabel({ ...ref, video: { durationMs: 0 } })).toBe("🎥 Video");
    const message = { id: "x", conversationId: "c", sortAt: "", kind: "text" as const, senderUserId: ASHA, mine: true, sentAt: "" };
    expect(previewOf({ ...message, body: attachmentLabel(ref), attachment: ref }, () => "")).toBe("🎥 Video (0:12)");
    expect(previewOf({ ...message, body: "Low tide", attachment: ref }, () => "")).toBe("🎥 Low tide");
    const file: AttachmentRef = { ...ref };
    delete file.video;
    expect(attachmentLabel(file)).toBe("📄 pier.mp4");
  });

  it("goes through the outbox to the recipient with everything about it", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    asha.api.uploadAttachment = async () => ({ id: `att_${"cd".repeat(16)}` });
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendAttachment(conv.id, {
      bytes: new Uint8Array(5000).fill(3),
      kind: "file",
      mime: "video/webm",
      name: "pier.webm",
      width: 160,
      height: 120,
      thumbnail: ref.thumbnail!,
      video: { durationMs: 2000 },
    });
    await settle([asha, ben]);
    const [received] = await thread(ben, conv.id);
    expect(received!.body).toBe("🎥 Video (0:02)");
    expect(received!.attachment).toMatchObject({ kind: "file", mime: "video/webm", name: "pier.webm", width: 160, height: 120, video: { durationMs: 2000 }, thumbnail: ref.thumbnail });
    expect(isVideo(received!.attachment!)).toBe(true);
  });
});

describe("MD-3 the first frame", () => {
  it("is taken a little in, or halfway through a very short clip, or at the start when the length is not known", () => {
    expect(posterTime(30)).toBe(POSTER_AT_SECONDS);
    expect(posterTime(0.1)).toBeCloseTo(0.05);
    expect(posterTime(0)).toBe(0);
    expect(posterTime(Number.POSITIVE_INFINITY)).toBe(0);
    expect(posterTime(Number.NaN)).toBe(0);
  });

  it("is scaled down to 640 on its longer side and never up", () => {
    expect(posterSize(1920, 1080)).toEqual({ width: 640, height: 360 });
    expect(posterSize(1080, 1920)).toEqual({ width: 360, height: 640 });
    expect(posterSize(160, 120)).toEqual({ width: 160, height: 120 });
  });
});
