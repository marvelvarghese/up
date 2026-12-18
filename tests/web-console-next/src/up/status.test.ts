/**
 * UP7's client: the photo encoder and cropper geometry, the photo cache,
 * Status encryption and its key envelope, the key's delivery to every member
 * device through the pairwise path, seen and "viewed by", and expiry.
 */
import { MessageStore, type StatusRecord } from "@web-console-next/lib/up/message-store";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import {
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_SIZES,
  STATUS_IMAGE_SIZES,
  clampCrop,
  cropSource,
  encodeToFit,
  type Encoder,
} from "@web-console-next/lib/up/image";
import { PhotoCache, photoKey, type PhotoStore } from "@web-console-next/lib/up/photo-cache";
import { shellView, showsTabBar, statusPath } from "@web-console-next/lib/up/routes";
import {
  STATUS_IMAGE_MAX_BYTES,
  buildStatusBoard,
  decryptStatus,
  encryptStatus,
  expiredRecords,
  firstUnseenIndex,
  ringSegments,
  statusFontSize,
  statusKeyToBase64,
} from "@web-console-next/lib/up/status";
import { validateAbout } from "@web-console-next/lib/up/people";
import { decodePayload, encodePayload, newMessageId, WireError } from "@web-console-next/lib/up/wire";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, tick } from "./chat-harness";

afterEach(() => stopAll());

const CNV = "cnv_" + "1".repeat(32);
const STS = "sts_" + "a".repeat(32);

/** A JPEG-like encoder: bytes grow with the area and the quality. WebP is a third smaller. */
function modelEncoder(options: { webp: boolean; bytesPerPixel?: number }): Encoder & { calls: string[] } {
  const calls: string[] = [];
  const encode = (async (size: number, quality: number, type: string) => {
    calls.push(`${type}@${size}/${quality}`);
    const actual = type === "image/webp" && !options.webp ? "image/png" : type;
    const factor = actual === "image/webp" ? 0.66 : actual === "image/png" ? 3 : 1;
    const bytes = Math.round(size * size * quality * (options.bytesPerPixel ?? 0.6) * factor);
    return { size: bytes, type: actual } as Blob;
  }) as Encoder & { calls: string[] };
  encode.calls = calls;
  return encode;
}

describe("the profile photo encoder", () => {
  it("steps quality, then size, down until the photo is at most 64 KiB, as WebP", async () => {
    const encode = modelEncoder({ webp: true });
    const out = await encodeToFit(encode, { maxBytes: PROFILE_PHOTO_MAX_BYTES, sizes: PROFILE_PHOTO_SIZES });
    expect(out.size).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
    expect(out.blob.size).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
    expect(out.type).toBe("image/webp");
    // It tried the larger sizes first.
    expect(encode.calls[0]).toBe("image/webp@640/0.86");
  });

  it("falls back to JPEG where the browser cannot write WebP, still under 64 KiB", async () => {
    const encode = modelEncoder({ webp: false, bytesPerPixel: 1.2 });
    const out = await encodeToFit(encode, { maxBytes: PROFILE_PHOTO_MAX_BYTES, sizes: PROFILE_PHOTO_SIZES });
    expect(out.type).toBe("image/jpeg");
    expect(out.blob.size).toBeLessThanOrEqual(64 * 1024);
  });

  it("a Status image is brought under 512 KiB; something that cannot fit is refused", async () => {
    const out = await encodeToFit(modelEncoder({ webp: true, bytesPerPixel: 1 }), { maxBytes: STATUS_IMAGE_MAX_BYTES, sizes: STATUS_IMAGE_SIZES });
    expect(out.blob.size).toBeLessThanOrEqual(STATUS_IMAGE_MAX_BYTES);
    await expect(encodeToFit(modelEncoder({ webp: true, bytesPerPixel: 100 }), { maxBytes: 1024, sizes: [128] })).rejects.toThrow(
      /small enough/,
    );
  });
});

describe("the square cropper", () => {
  it("at zoom 1 takes the centred square of a landscape picture", () => {
    expect(cropSource(1200, 800, 280, { zoom: 1, x: 0, y: 0 })).toEqual({ sx: 200, sy: 0, size: 800 });
  });

  it("dragging cannot reveal an edge, and zoom narrows the square", () => {
    const clamped = clampCrop(1200, 800, 280, { zoom: 1, x: 10_000, y: 50 });
    expect(clamped.y).toBe(0);
    expect(clamped.x).toBeCloseTo(70); // (1200 * 0.35 - 280) / 2
    const left = cropSource(1200, 800, 280, { zoom: 1, x: 10_000, y: 0 });
    expect(left.sx).toBe(0);
    const zoomed = cropSource(1200, 800, 280, { zoom: 2, x: 0, y: 0 });
    expect(zoomed.size).toBeCloseTo(400);
    expect(zoomed.sx).toBeCloseTo(400);
    expect(zoomed.sy).toBeCloseTo(200);
  });
});

describe("the photo cache", () => {
  function memoryStore(): PhotoStore & { map: Map<string, Blob> } {
    const map = new Map<string, Blob>();
    return {
      map,
      match: async (key) => map.get(key) ?? null,
      put: async (key, blob) => void map.set(key, blob),
      prune: async (prefix, keep) => {
        for (const key of [...map.keys()]) if (key.startsWith(prefix) && key !== keep) map.delete(key);
      },
    };
  }

  it("fetches a version once; a reload (a new cache over the same store) does not fetch it again", async () => {
    const store = memoryStore();
    const fetched: string[] = [];
    let n = 0;
    const deps = {
      orgId: "org_1",
      store,
      fetchPhoto: async (userId: string, version: string) => {
        fetched.push(`${userId}@${version}`);
        return { bytes: new Uint8Array([1, 2, 3]).buffer, contentType: "image/webp" };
      },
      createUrl: () => `blob:${++n}`,
      revokeUrl: () => {},
    };
    const first = new PhotoCache(deps);
    expect(await first.url(BEN, "v1")).toBe("blob:1");
    expect(await first.url(BEN, "v1")).toBe("blob:1");
    expect(first.peek(BEN, "v1")).toBe("blob:1");
    const reloaded = new PhotoCache(deps);
    expect(await reloaded.url(BEN, "v1")).toBe("blob:2");
    expect(fetched).toEqual([`${BEN}@v1`]);
    expect([...store.map.keys()]).toEqual([photoKey("org_1", BEN, "v1")]);
  });

  it("a new version is fetched, replaces the old in the store, and the old object URL is released", async () => {
    const store = memoryStore();
    const revoked: string[] = [];
    let n = 0;
    const cache = new PhotoCache({
      orgId: "org_1",
      store,
      fetchPhoto: async () => ({ bytes: new Uint8Array([9]).buffer, contentType: "image/jpeg" }),
      createUrl: () => `blob:${++n}`,
      revokeUrl: (url) => revoked.push(url),
    });
    await cache.url(BEN, "v1");
    await cache.url(BEN, "v2");
    expect(revoked).toEqual(["blob:1"]);
    expect([...store.map.keys()]).toEqual([photoKey("org_1", BEN, "v2")]);
  });

  it("a failed fetch is not remembered", async () => {
    let fail = true;
    const cache = new PhotoCache({
      orgId: "org_1",
      store: null,
      fetchPhoto: async () => {
        if (fail) throw new Error("offline");
        return { bytes: new Uint8Array([1]).buffer, contentType: "image/webp" };
      },
      createUrl: () => "blob:x",
      revokeUrl: () => {},
    });
    expect(await cache.url(BEN, "v1")).toBeNull();
    fail = false;
    expect(await cache.url(BEN, "v1")).toBe("blob:x");
  });
});

describe("Status encryption", () => {
  it("round-trips a text item under a fresh 32-byte key; each post has its own key and IV", async () => {
    const content = { type: "text" as const, text: "Back at 6", background: "#4f46e5" };
    const a = await encryptStatus(content);
    const b = await encryptStatus(content);
    expect(a.key).toHaveLength(32);
    expect(Buffer.from(a.key).equals(Buffer.from(b.key))).toBe(false);
    expect(Buffer.from(a.ciphertext).equals(Buffer.from(b.ciphertext))).toBe(false);
    expect(await decryptStatus(a.ciphertext, a.key)).toEqual(content);
    // Padded: the ciphertext length says little about the text.
    expect((a.ciphertext.length - 12 - 16) % 256).toBe(0);
    expect(Buffer.from(a.ciphertext).toString("latin1")).not.toContain("Back at 6");
  });

  it("round-trips an image with a caption", async () => {
    const content = { type: "image" as const, mime: "image/webp" as const, data: Buffer.from("RIFF....WEBP").toString("base64"), width: 10, height: 8, caption: "Harbour" };
    const sealed = await encryptStatus(content);
    expect(await decryptStatus(sealed.ciphertext, sealed.key)).toEqual(content);
  });

  it("refuses the wrong key and a tampered ciphertext", async () => {
    const sealed = await encryptStatus({ type: "text", text: "hi", background: "#0f766e" });
    const other = await encryptStatus({ type: "text", text: "hi", background: "#0f766e" });
    await expect(decryptStatus(sealed.ciphertext, other.key)).rejects.toThrow();
    const tampered = new Uint8Array(sealed.ciphertext);
    tampered[20] = tampered[20]! ^ 1;
    await expect(decryptStatus(tampered, sealed.key)).rejects.toThrow();
  });

  it("refuses to seal what a receiver would not read", async () => {
    await expect(encryptStatus({ type: "text", text: "  ", background: "#4f46e5" })).rejects.toThrow();
    await expect(encryptStatus({ type: "text", text: "x", background: "red" })).rejects.toThrow();
  });

  it("the font size shrinks as the text grows", () => {
    expect(statusFontSize("Hi")).toBeGreaterThan(statusFontSize("x".repeat(100)));
    expect(statusFontSize("x".repeat(100))).toBeGreaterThan(statusFontSize("x".repeat(500)));
  });
});

describe("the status-key and status-view envelopes", () => {
  it("round-trip, and a bad key or id is refused", async () => {
    const { key } = await encryptStatus({ type: "text", text: "x", background: "#4f46e5" });
    const base = { v: 1 as const, id: newMessageId(), conversationId: CNV, sentAt: "2026-12-10T10:00:00.000Z" };
    const statusKey = { ...base, kind: "status-key" as const, statusId: STS, key: statusKeyToBase64(key), expiresAt: "2026-12-11T10:00:00.000Z" };
    expect(decodePayload(encodePayload(statusKey))).toEqual(statusKey);
    const view = { ...base, kind: "status-view" as const, statusId: STS };
    expect(decodePayload(encodePayload(view))).toEqual(view);
    expect(() => decodePayload(encodePayload({ ...statusKey, key: "short" }))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...view, statusId: "sts_nope" }))).toThrow(WireError);
  });
});

describe("delivering a Status key", () => {
  const people = [ASHA, BEN, CHIARA].map((userId) => ({ userId, displayName: null, email: null, role: "viewer" }));
  function server(): FakeUpServer {
    const created = new FakeUpServer(people);
    created.now = () => new Date(tick());
    return created;
  }

  function ownRecord(expiresAt: string): StatusRecord {
    return {
      id: STS,
      authorUserId: ASHA,
      key: Buffer.alloc(32, 7).toString("base64"),
      expiresAt,
      receivedAt: new Date(tick()).toISOString(),
      seen: true,
      viewSent: true,
      viewers: [],
    };
  }

  it("reaches every other member's devices and the author's other device, and shows in no chat list", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const expiresAt = new Date(tick() + 86_400_000).toISOString();
    await asha.messenger.shareStatus(ownRecord(expiresAt), [ASHA, BEN, CHIARA]);
    await settle([asha, ashaTwo, ben, chiara]);

    for (const device of [ben, chiara]) {
      const record = device.store.status(STS);
      expect(record).toMatchObject({ authorUserId: ASHA, key: ownRecord(expiresAt).key, expiresAt, seen: false, viewers: [] });
      // The direct conversation exists for the key, but it is not a chat.
      const listed = visibleConversations(device.store.conversations(), { filter: "all", query: "", activeId: null, nameOf: () => "" });
      expect(listed).toEqual([]);
      expect(device.store.conversations().every((c) => c.unread === 0 && c.last === null)).toBe(true);
    }
    expect(ashaTwo.store.status(STS)).toMatchObject({ authorUserId: ASHA });
    expect(visibleConversations(asha.store.conversations(), { filter: "all", query: "", activeId: null, nameOf: () => "" })).toEqual([]);
    // No receipts went back for a key.
    expect(asha.store.outbox()).toEqual([]);
    expect(s.sends.filter((send) => send.userId !== ASHA)).toEqual([]);
  });

  it("viewing sends one status-view: the author sees the viewer, the viewer's other device marks it seen", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const benTwo = await addDevice(s, BEN, { sameIdentityAs: ben });
    await asha.messenger.shareStatus(ownRecord(new Date(tick() + 86_400_000).toISOString()), [BEN]);
    await settle([asha, ben, benTwo]);
    expect(ben.store.status(STS)?.seen).toBe(false);

    await ben.messenger.markStatusSeen(STS);
    await ben.messenger.markStatusSeen(STS); // once per item
    await settle([asha, ben, benTwo]);

    expect(ben.store.status(STS)).toMatchObject({ seen: true, viewSent: true });
    expect(asha.store.status(STS)?.viewers.map((v) => v.userId)).toEqual([BEN]);
    expect(benTwo.store.status(STS)?.seen).toBe(true);
    const views = s.sends.filter((send) => send.userId === BEN && send.body.envelopes.length > 0);
    expect(views).toHaveLength(1);
  });

  it("keys ride the receipt lane: a text sent after a post is not held behind them", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.shareStatus(ownRecord(new Date(tick() + 86_400_000).toISOString()), [BEN, CHIARA]);
    await asha.messenger.sendText(conversation.id, "after the post");
    await settle([asha, ben]);
    expect(ben.store.status(STS)).not.toBeNull();
    const listed = visibleConversations(ben.store.conversations(), { filter: "all", query: "", activeId: null, nameOf: () => "" });
    expect(listed.map((c) => c.last?.preview)).toEqual(["after the post"]);
    expect(asha.store.outbox()).toEqual([]);
  });

  it("a key for an item that has already expired is not kept; expired keys are swept", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await asha.messenger.shareStatus(ownRecord(new Date(tick() - 1000).toISOString()), [BEN]);
    await settle([asha, ben]);
    expect(ben.store.status(STS)).toBeNull();
    expect(expiredRecords(asha.store.statuses(), tick() + 120_000)).toEqual([STS]);
    await asha.messenger.forgetStatuses([STS]);
    expect(asha.store.status(STS)).toBeNull();
    expect(asha.backend.raw.status.size).toBe(0);
  });

  it("keys rest sealed and survive reopening the store", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "test.status");
    const record = { ...ownRecord("2030-01-01T00:00:00.000Z"), viewers: [{ userId: BEN, at: "2026-12-10T10:00:00.000Z" }] };
    await store.commit({ statuses: [record] });
    const sealed = Buffer.from(backend.raw.status.get(STS)!.ciphertext).toString("latin1");
    expect(sealed).not.toContain(record.key);
    const reopened = await MessageStore.open(backend, "test.status");
    expect(reopened.status(STS)).toEqual(record);
  });
});

describe("the Status board", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  const item = (id: string, author: string, createdAt: string, expiresAt = "2026-12-11T09:00:00.000Z") => ({
    id: `sts_${id.padEnd(32, "0")}`,
    authorUserId: author,
    authorDeviceId: "dev_" + "0".repeat(32),
    createdAt,
    expiresAt,
    size: 100,
  });
  const record = (id: string, author: string, seen: boolean): StatusRecord => ({
    id: `sts_${id.padEnd(32, "0")}`,
    authorUserId: author,
    key: "k",
    expiresAt: "2026-12-11T09:00:00.000Z",
    receivedAt: "2026-12-10T09:00:00.000Z",
    seen,
    viewSent: seen,
    viewers: [],
  });

  it("splits mine, recent (anything unseen) and viewed; oldest first within an author; expired items vanish", () => {
    const board = buildStatusBoard(
      [
        item("b2", BEN, "2026-12-10T11:00:00.000Z"),
        item("c1", CHIARA, "2026-12-10T10:30:00.000Z"),
        item("b1", BEN, "2026-12-10T09:00:00.000Z"),
        item("a1", ASHA, "2026-12-10T08:00:00.000Z"),
        item("old", CHIARA, "2026-12-09T08:00:00.000Z", "2026-12-10T08:00:00.000Z"),
      ],
      [record("b1", BEN, true), record("c1", CHIARA, true)],
      { selfId: ASHA, now },
    );
    expect(board.mine.map((e) => e.id)).toEqual([item("a1", ASHA, "").id]);
    expect(board.recent.map((a) => a.userId)).toEqual([BEN]);
    expect(board.recent[0]!.items.map((e) => [e.seen, e.record !== null])).toEqual([
      [true, true],
      [false, false], // no key yet: "Waiting for this update"
    ]);
    expect(firstUnseenIndex(board.recent[0]!.items)).toBe(1);
    expect(board.viewed.map((a) => a.userId)).toEqual([CHIARA]);
    expect(board.viewed[0]!.items).toHaveLength(1);
  });

  it("one ring segment per item", () => {
    expect(ringSegments(1, 100)).toEqual([{ length: 100, offset: 0 }]);
    const three = ringSegments(3, 120);
    expect(three).toHaveLength(3);
    expect(three.reduce((sum, s) => sum + s.length, 0)).toBeLessThan(120);
  });
});

describe("the about line", () => {
  it("is one line of at most 140 code points", () => {
    expect(validateAbout("  At work  ")).toEqual({ ok: true, value: "At work" });
    expect(validateAbout("a\nb").ok).toBe(false);
    expect(validateAbout("x".repeat(141)).ok).toBe(false);
    expect(validateAbout("😀".repeat(140)).ok).toBe(true);
  });
});

describe("the Status tab's address", () => {
  it("is /w/{workspace}/status, a list pane with the tab bar", () => {
    expect(statusPath("harbour-street")).toBe("/w/harbour-street/status");
    const view = shellView("harbour-street", ["status"]);
    expect(view).toMatchObject({ list: "status", detail: { kind: "status" }, phonePane: "list" });
    expect(showsTabBar(view)).toBe(true);
    expect(showsTabBar(shellView("harbour-street", []))).toBe(true);
    expect(showsTabBar(shellView("harbour-street", ["c", BEN]))).toBe(false);
    expect(showsTabBar(shellView("harbour-street", ["settings"]))).toBe(true);
    expect(showsTabBar(shellView("harbour-street", ["settings", "about"]))).toBe(false);
  });
});
