import {
  DEFAULT_AUTO_DOWNLOAD,
  autoDownloads,
  mediaClassOf,
  networkKindOf,
  readAutoDownload,
  writeAutoDownload,
} from "@web-console-next/lib/up/media/auto-download";
import { KEPT_CAP_BYTES, evictions, memoryKeptMedia, verifiedKept, type KeptEntry } from "@web-console-next/lib/up/media/kept-media";
import { mediaOf, scanChatMedia, usageByChat } from "@web-console-next/lib/up/media/media-index";
import { memoryPendingUploads } from "@web-console-next/lib/up/media/pending-uploads";
import type { AttachmentRef } from "@web-console-next/lib/up/attachments";
import { messageSortKey, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";

// up-media MD-6: what is kept on the device and how it is bounded, what
// downloads by itself, and a chat's media, links and files read from the
// history. The screens are in e2e/media-storage.spec.ts.

afterEach(() => stopAll());

describe("MD-6 media kept on the device", () => {
  it("keeps ciphertext by attachment id; a read counts as a use", async () => {
    let clock = 1000;
    const kept = memoryKeptMedia({ now: () => clock });
    await kept.put("att_a", new Uint8Array([1, 2, 3]));
    clock = 2000;
    await kept.put("att_b", new Uint8Array(10));
    expect(await kept.has("att_a")).toBe(true);
    expect(await kept.has("att_z")).toBe(false);
    clock = 3000;
    expect(await kept.get("att_a")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await kept.get("att_z")).toBeUndefined();
    expect((await kept.list()).sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: "att_a", size: 3, storedAt: 1000, usedAt: 3000 },
      { id: "att_b", size: 10, storedAt: 2000, usedAt: 2000 },
    ]);
    await kept.delete(["att_a", "att_missing"]);
    expect((await kept.list()).map((entry) => entry.id)).toEqual(["att_b"]);
    await kept.clear();
    expect(await kept.list()).toEqual([]);
  });

  it("is bounded: past the cap, the least recently used go, never the one just stored", async () => {
    let clock = 0;
    const kept = memoryKeptMedia({ capBytes: 100, now: () => ++clock });
    await kept.put("old", new Uint8Array(40));
    await kept.put("mid", new Uint8Array(40));
    await kept.get("old"); // old is now the more recently used
    await kept.put("new", new Uint8Array(40));
    expect((await kept.list()).map((entry) => entry.id).sort()).toEqual(["new", "old"]);
    // One thing larger than the cap is still kept (it was asked for), alone.
    await kept.put("huge", new Uint8Array(500));
    expect((await kept.list()).map((entry) => entry.id)).toEqual(["huge"]);
    expect(KEPT_CAP_BYTES).toBe(512 * 1024 * 1024);
  });

  it("chooses what to drop without touching the store", () => {
    const entry = (id: string, size: number, usedAt: number): KeptEntry => ({ id, size, storedAt: 0, usedAt });
    const entries = [entry("a", 50, 3), entry("b", 50, 1), entry("c", 50, 2)];
    expect(evictions(entries, 150)).toEqual([]);
    expect(evictions(entries, 100)).toEqual(["b"]);
    expect(evictions(entries, 60)).toEqual(["b", "c"]);
    expect(evictions(entries, 60, "b")).toEqual(["c", "a"]);
    expect(evictions([], 0)).toEqual([]);
  });

  it("the sender's own upload becomes this device's kept copy under the server's id", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const kept = memoryKeptMedia();
    const pending = memoryPendingUploads();
    const promoted: string[] = [];
    const uploads = {
      ...pending,
      promote: async (localId: string, id: string) => {
        const found = await pending.get(localId);
        if (found) await kept.put(id, found.ciphertext);
        await pending.delete(localId);
        promoted.push(`${localId}->${id}`);
      },
    };
    const asha = await addDevice(server, ASHA, { uploads });
    await addDevice(server, BEN);
    const uploaded: Uint8Array[] = [];
    asha.api.uploadAttachment = async (ciphertext) => {
      uploaded.push(new Uint8Array(ciphertext));
      return { id: `att_${"7".repeat(32)}` };
    };
    await settle([asha]);
    const conv = await asha.messenger.openDirect(BEN);
    const { attachment } = await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(3000).fill(5), kind: "image", mime: "image/jpeg" });
    await settle([asha]);
    expect(promoted).toEqual([`${attachment.id}->att_${"7".repeat(32)}`]);
    expect(await kept.get(`att_${"7".repeat(32)}`)).toEqual(uploaded[0]);
    expect(await pending.list()).toEqual([]);
  });
});

describe("MD-6 kept bytes are used only when they are the attachment's", () => {
  it("returns the ciphertext whose SHA-256 is the message's digest; drops anything else under the id", async () => {
    const kept = memoryKeptMedia();
    const right = new Uint8Array(300).map((_, i) => (i * 7) & 0xff);
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", right)).toString("base64");
    await kept.put("att_a", right);
    expect(await verifiedKept(kept, "att_a", digest)).toEqual(right);
    expect(await kept.has("att_a")).toBe(true);

    // Another object's bytes under the same id (an id handed out twice, a damaged record): not used, and not kept.
    await kept.put("att_b", new Uint8Array(300).fill(9));
    expect(await verifiedKept(kept, "att_b", digest)).toBeUndefined();
    expect(await kept.has("att_b")).toBe(false);
    expect(await verifiedKept(kept, "att_none", digest)).toBeUndefined();
  });
});

describe("MD-6 what downloads by itself", () => {
  it("defaults: photos and voice always; videos and files on Wi-Fi", () => {
    expect(DEFAULT_AUTO_DOWNLOAD).toEqual({ photos: "always", voice: "always", video: "wifi", files: "wifi" });
  });

  it("always, never, and on Wi-Fi only (which holds back on mobile data, and downloads when the browser does not say)", () => {
    for (const network of ["wifi", "cellular", "unknown"] as const) {
      expect(autoDownloads("always", network)).toBe(true);
      expect(autoDownloads("never", network)).toBe(false);
    }
    expect(autoDownloads("wifi", "wifi")).toBe(true);
    expect(autoDownloads("wifi", "cellular")).toBe(false);
    expect(autoDownloads("wifi", "unknown")).toBe(true);
  });

  it("reads the network from what the browser says, and data saving counts as mobile data", () => {
    expect(networkKindOf(undefined)).toBe("unknown");
    expect(networkKindOf({})).toBe("unknown");
    expect(networkKindOf({ type: "wifi" })).toBe("wifi");
    expect(networkKindOf({ type: "ethernet" })).toBe("wifi");
    expect(networkKindOf({ type: "cellular" })).toBe("cellular");
    expect(networkKindOf({ type: "wifi", saveData: true })).toBe("cellular");
    expect(networkKindOf({ type: "bluetooth" })).toBe("unknown");
  });

  it("puts every attachment under one of the four settings", () => {
    expect(mediaClassOf({ kind: "image" })).toBe("photos");
    expect(mediaClassOf({ kind: "voice" })).toBe("voice");
    expect(mediaClassOf({ kind: "file", video: { durationMs: 1 } })).toBe("video");
    expect(mediaClassOf({ kind: "file" })).toBe("files");
  });

  it("is kept per member, and nonsense in storage falls back to the defaults", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readAutoDownload("usr_a", storage)).toEqual(DEFAULT_AUTO_DOWNLOAD);
    writeAutoDownload("usr_a", { ...DEFAULT_AUTO_DOWNLOAD, photos: "never", video: "always" }, storage);
    expect(readAutoDownload("usr_a", storage)).toEqual({ photos: "never", voice: "always", video: "always", files: "wifi" });
    expect(readAutoDownload("usr_b", storage)).toEqual(DEFAULT_AUTO_DOWNLOAD);
    store.set("up.auto-download.usr_c", JSON.stringify({ photos: "sometimes", voice: 3, files: "never" }));
    expect(readAutoDownload("usr_c", storage)).toEqual({ ...DEFAULT_AUTO_DOWNLOAD, files: "never" });
    store.set("up.auto-download.usr_d", "{not json");
    expect(readAutoDownload("usr_d", storage)).toEqual(DEFAULT_AUTO_DOWNLOAD);
    const broken = { getItem: () => { throw new Error("denied"); } };
    expect(readAutoDownload("usr_a", broken)).toEqual(DEFAULT_AUTO_DOWNLOAD);
  });
});

const ref = (id: string, extra: Partial<AttachmentRef> = {}): AttachmentRef => ({
  kind: "image",
  id: `att_${id.padStart(32, "0")}`,
  key: Buffer.alloc(32, 7).toString("base64"),
  digest: Buffer.alloc(32, Number(id) || 1).toString("base64"),
  mime: "image/jpeg",
  size: 1000,
  ...extra,
});

const message = (n: number, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id: `m${String(n).padStart(5, "0")}`,
  conversationId: "cnv_x",
  sortAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(),
  sentAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(),
  kind: "text",
  senderUserId: n % 2 ? ASHA : BEN,
  mine: n % 2 === 1,
  body: `message ${n}`,
  ...extra,
});

describe("MD-6 a chat's media, links and files", () => {
  it("sorts one message into what it carries", () => {
    expect(mediaOf(message(1))).toEqual({ links: [] });
    expect(mediaOf(message(2, { attachment: ref("2") })).media?.attachment.id).toBe(ref("2").id);
    expect(mediaOf(message(3, { attachment: ref("3", { kind: "file", mime: "video/mp4", video: { durationMs: 5 } }) })).media).toBeDefined();
    expect(mediaOf(message(4, { attachment: ref("4", { kind: "file", mime: "application/pdf", name: "a.pdf" }) })).file).toBeDefined();
    expect(mediaOf(message(5, { attachment: ref("5", { kind: "voice", mime: "audio/webm" }) })).file).toBeDefined();
    const preview = { url: "https://example.com/a", title: "A" };
    const links = mediaOf(message(6, { body: "https://example.com/a and https://example.com/a again, www.example.org, mail a@example.com", preview })).links;
    expect(links.map((link) => [link.href, link.preview?.title])).toEqual([
      ["https://example.com/a", "A"],
      ["https://www.example.org/", undefined],
    ]);
    // A notice is not a message with media.
    expect(mediaOf(message(7, { kind: "group_event", body: "https://example.com" }))).toEqual({ links: [] });
  });

  it("reads the whole history a page at a time, newest first, and can be stopped", async () => {
    const all: StoredMessage[] = [];
    for (let n = 1; n <= 450; n++) {
      all.push(message(n, n % 50 === 0 ? { attachment: ref(String(n)) } : n % 75 === 0 ? { body: `see https://example.com/${n}` } : {}));
    }
    const pages: (string | null)[] = [];
    const store = {
      page: async (_conversation: string, before: string | null, limit: number) => {
        pages.push(before);
        const upTo = before === null ? all : all.filter((m) => messageSortKey(m) < before);
        return upTo.slice(-limit);
      },
    };
    const found = await scanChatMedia(store, "cnv_x");
    expect(pages).toHaveLength(3);
    expect(found.media.map((item) => item.messageId)).toEqual(["m00450", "m00400", "m00350", "m00300", "m00250", "m00200", "m00150", "m00100", "m00050"]);
    expect(found.links.map((item) => item.href)).toEqual(["https://example.com/375", "https://example.com/225", "https://example.com/75"]);
    expect(found.attachmentIds).toHaveLength(9);

    pages.length = 0;
    const partial = await scanChatMedia(store, "cnv_x", () => false);
    expect(pages).toHaveLength(1);
    expect(partial.media.length).toBeLessThan(found.media.length);
  });

  it("lists what a real exchange left on the device", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    let n = 0;
    asha.api.uploadAttachment = async () => ({ id: `att_${String(++n).padStart(32, "0")}` });
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(100).fill(1), kind: "image", mime: "image/jpeg" });
    await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(100).fill(2), kind: "file", mime: "application/pdf", name: "plan.pdf" });
    await asha.messenger.sendText(conv.id, "Timetable: https://example.com/ferries");
    await settle([asha, ben]);
    expect(await thread(ben, conv.id)).toHaveLength(3);
    const found = await scanChatMedia(ben.store, conv.id);
    expect(found.media).toHaveLength(1);
    expect(found.files.map((item) => item.attachment.name)).toEqual(["plan.pdf"]);
    expect(found.links.map((item) => item.href)).toEqual(["https://example.com/ferries"]);
    expect(found.attachmentIds.sort()).toEqual([`att_${"1".padStart(32, "0")}`, `att_${"2".padStart(32, "0")}`]);
  });

  it("adds up what each chat keeps, counts a shared attachment once, and names what belongs to no chat", () => {
    const kept = new Map([
      ["a", 100],
      ["b", 300],
      ["c", 50],
      ["orphan", 7],
    ]);
    const usage = usageByChat(kept, [
      { conversationId: "one", attachmentIds: ["a", "c", "not-kept"] },
      { conversationId: "two", attachmentIds: ["b", "a"] },
      { conversationId: "three", attachmentIds: ["not-kept-either"] },
    ]);
    expect(usage.chats).toEqual([
      { conversationId: "two", count: 1, bytes: 300, ids: ["b"] },
      { conversationId: "one", count: 2, bytes: 150, ids: ["a", "c"] },
    ]);
    expect(usage.other).toEqual({ conversationId: "", count: 1, bytes: 7, ids: ["orphan"] });
  });
});
