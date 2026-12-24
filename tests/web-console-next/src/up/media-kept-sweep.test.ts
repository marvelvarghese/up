import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import { memoryKeptMedia } from "@web-console-next/lib/up/media/kept-media";
import { KEPT_GRACE_MS, forgetKeptMedia, removesMedia, sweepKeptMedia, watchKeptMedia } from "@web-console-next/lib/up/media/kept-sweep";
import { openMediaDatabase, pendingUploadsDatabaseName, wipeMediaDatabases } from "@web-console-next/lib/up/media/pending-uploads";
import { KNOWN_DATABASES, panicWipe } from "@web-console-next/lib/up/panic-wipe";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

// up-media MD-6: what this device keeps of a photo or a file does not outlive its message.

const people = [
  { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" as const },
  { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" as const },
];

afterEach(() => stopAll());

function photo(seed: number): Uint8Array {
  const bytes = new Uint8Array(2000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + seed) & 0xff;
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}

/** Timers the test runs by hand. */
function handTimers() {
  const waiting: { run: () => void; ms: number }[] = [];
  return {
    waiting,
    setTimer: (run: () => void, ms: number) => {
      const timer = { run, ms };
      waiting.push(timer);
      return timer;
    },
    clearTimer: (timer: unknown) => void waiting.splice(waiting.indexOf(timer as (typeof waiting)[number]), 1),
    /** Run what is due and wait for the sweep it starts. */
    async fire() {
      for (const timer of waiting.splice(0)) timer.run();
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

/** Asha and Ben, with two photos from Asha that Ben's device has kept. */
async function twoKeptPhotos() {
  const server = new FakeUpServer(people);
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
  asha.api.deleteAttachment = async (id) => void bucket.delete(id);
  await settle([asha, ben]);
  const conv = await asha.messenger.openDirect(BEN);
  return { server, asha, ben, bucket, conv };
}

async function sendAndKeep(asha: TestDevice, ben: TestDevice, bucket: Map<string, Uint8Array>, conversationId: string, seed: number, kept: ReturnType<typeof memoryKeptMedia>) {
  const sent = await asha.messenger.sendAttachment(conversationId, { bytes: photo(seed), kind: "image", mime: "image/jpeg" });
  await settle([asha, ben]);
  const received = (await thread(ben, conversationId)).find((message) => message.id === sent.message.id)!;
  await kept.put(received.attachment!.id, bucket.get(received.attachment!.id)!);
  return received;
}

describe("MD-6 kept media follows its message", () => {
  it("a disappearing message that expires takes its kept bytes with it; the other photo stays", async () => {
    const { asha, ben, bucket, conv } = await twoKeptPhotos();
    let clock = 1_000_000;
    const kept = memoryKeptMedia({ now: () => clock });
    const stays = await sendAndKeep(asha, ben, bucket, conv.id, 1, kept);
    await asha.messenger.setDisappearing(conv.id, 30);
    await settle([asha, ben]);
    const expires = await sendAndKeep(asha, ben, bucket, conv.id, 2, kept);
    expect((await kept.list()).map((entry) => entry.id).sort()).toEqual([stays.attachment!.id, expires.attachment!.id].sort());

    const timers = handTimers();
    const stop = watchKeptMedia(ben.messenger, kept, { ...timers, now: () => clock });
    clock += KEPT_GRACE_MS + 1;
    // The sweep after the start finds nothing to drop: both messages are there.
    await timers.fire();
    expect(await kept.list()).toHaveLength(2);

    for (let i = 0; i < 60; i++) tick();
    await ben.messenger.pruneExpired();
    expect((await thread(ben, conv.id)).some((message) => message.id === expires.id)).toBe(false);
    expect(timers.waiting).toHaveLength(1);
    await timers.fire();
    expect((await kept.list()).map((entry) => entry.id)).toEqual([stays.attachment!.id]);
    stop();
  });

  it("deleted from this device, and deleted for everyone by its sender: the bytes go in both cases", async () => {
    const { asha, ben, bucket, conv } = await twoKeptPhotos();
    let clock = 1_000_000;
    const kept = memoryKeptMedia({ now: () => clock });
    const first = await sendAndKeep(asha, ben, bucket, conv.id, 1, kept);
    const second = await sendAndKeep(asha, ben, bucket, conv.id, 2, kept);
    const third = await sendAndKeep(asha, ben, bucket, conv.id, 3, kept);
    clock += KEPT_GRACE_MS + 1;
    const timers = handTimers();
    const stop = watchKeptMedia(ben.messenger, kept, { ...timers, now: () => clock });
    await timers.fire();
    expect(await kept.list()).toHaveLength(3);

    await ben.messenger.deleteForMe(conv.id, first.id);
    await timers.fire();
    expect((await kept.list()).map((entry) => entry.id).sort()).toEqual([second.attachment!.id, third.attachment!.id].sort());

    // Asha deletes the second for everyone: Ben's device keeps a stub without the photo, and not the bytes.
    expect(await deleteForEveryone(asha.messenger.actions, conv.id, second.id)).toBe("deleted");
    await settle([asha, ben]);
    const stub = (await thread(ben, conv.id)).find((message) => message.id === second.id)!;
    expect(stub.deletedBy).toBe(ASHA);
    expect(stub.attachment).toBeUndefined();
    await timers.fire();
    expect((await kept.list()).map((entry) => entry.id)).toEqual([third.attachment!.id]);
    stop();
    expect(timers.waiting).toHaveLength(0);
  });

  it("leaves alone what was kept a moment ago, and looks again once the grace has passed", async () => {
    const { ben } = await twoKeptPhotos();
    let clock = 1_000_000;
    const kept = memoryKeptMedia({ now: () => clock });
    await kept.put(`att_${"9".repeat(32)}`, new Uint8Array(10));
    expect(await sweepKeptMedia(kept, ben.messenger.store, { now: () => clock })).toEqual({ dropped: [], waiting: 1 });

    const timers = handTimers();
    const stop = watchKeptMedia(ben.messenger, kept, { ...timers, now: () => clock });
    await timers.fire();
    expect(await kept.list()).toHaveLength(1);
    expect(timers.waiting.map((timer) => timer.ms)).toEqual([KEPT_GRACE_MS]);
    clock += KEPT_GRACE_MS + 1;
    await timers.fire();
    expect(await kept.list()).toEqual([]);
    stop();
  });

  it("only removals and deletes-for-everyone start a sweep; the direct call drops what it is given", async () => {
    expect(removesMedia({ type: "removed", conversationId: "c", ids: ["m"] })).toBe(true);
    expect(removesMedia({ type: "conversations" })).toBe(false);
    const base = { id: "m", conversationId: "c", sortAt: "", kind: "text" as const, senderUserId: ASHA, mine: false, sentAt: "" };
    expect(removesMedia({ type: "messages", conversationId: "c", messages: [base] })).toBe(false);
    expect(removesMedia({ type: "messages", conversationId: "c", messages: [{ ...base, deletedBy: ASHA }] })).toBe(true);

    const kept = memoryKeptMedia();
    await kept.put("att_a", new Uint8Array(4));
    await kept.put("att_b", new Uint8Array(4));
    await forgetKeptMedia(kept, ["att_a"]);
    expect((await kept.list()).map((entry) => entry.id)).toEqual(["att_b"]);
    await forgetKeptMedia({ delete: async () => Promise.reject(new Error("closed")) }, ["att_b"]);
  });
});

describe("MD-6 the panic wipe clears kept media", () => {
  it("closes the media database this page has open and deletes it by name, even where the browser cannot list databases", async () => {
    const log: string[] = [];
    const stores = new Set<string>();
    const factory = {
      open: (name: string, version: number) => {
        log.push(`open ${name} v${version}`);
        const database = {
          objectStoreNames: { contains: (store: string) => stores.has(store) },
          createObjectStore: (store: string) => void stores.add(store),
          close: () => void log.push(`close ${name}`),
          onversionchange: null,
        };
        const request = { result: database } as unknown as IDBOpenDBRequest;
        setTimeout(() => {
          request.onupgradeneeded?.call(request, new Event("upgradeneeded") as IDBVersionChangeEvent);
          request.onsuccess?.call(request, new Event("success"));
        }, 0);
        return request;
      },
      deleteDatabase: (name: string) => {
        log.push(`delete ${name}`);
        const request = {} as IDBOpenDBRequest;
        setTimeout(() => request.onsuccess?.call(request, new Event("success")), 0);
        return request;
      },
    };
    const g = globalThis as unknown as { indexedDB?: unknown };
    const before = g.indexedDB;
    g.indexedDB = factory;
    try {
      const name = pendingUploadsDatabaseName("org_1", "usr_1");
      await openMediaDatabase(name);
      expect([...stores].sort()).toEqual(["kept", "pending"]);

      // The wipe is given a browser that cannot list its databases: only the known names are its own to delete.
      const wiped = await panicWipe({ indexedDB: { deleteDatabase: factory.deleteDatabase } });
      expect(wiped.databases).toEqual(KNOWN_DATABASES);
      expect(log).toContain(`close ${name}`);
      expect(log).toContain(`delete ${name}`);
      expect(log.indexOf(`close ${name}`)).toBeLessThan(log.indexOf(`delete ${name}`));

      // Nothing is left open: a second wipe has nothing of the media store to delete.
      expect(await wipeMediaDatabases(factory)).toEqual([]);
    } finally {
      g.indexedDB = before;
    }
  });
});

describe("MD-6 the media database from MD-1 is upgraded in place", () => {
  it("a database left at version 1 with `pending` in it gains `kept`; nothing is made twice or removed", async () => {
    // What MD-1 left on a device: version 1, one store.
    const stores = new Set<string>(["pending"]);
    const made: string[] = [];
    const removed: string[] = [];
    let stored = 1;
    const asked: number[] = [];
    const factory = {
      open: (_name: string, version: number) => {
        asked.push(version);
        const database = {
          objectStoreNames: { contains: (store: string) => stores.has(store) },
          createObjectStore: (store: string) => {
            if (stores.has(store)) throw new Error(`ConstraintError: ${store} exists`);
            stores.add(store);
            made.push(store);
          },
          deleteObjectStore: (store: string) => void removed.push(store),
          close: () => undefined,
          onversionchange: null,
        };
        const request = { result: database } as unknown as IDBOpenDBRequest;
        setTimeout(() => {
          // The browser runs the upgrade only when the version asked for is above the one stored.
          if (version > stored) {
            request.onupgradeneeded?.call(request, new Event("upgradeneeded") as IDBVersionChangeEvent);
            stored = version;
          }
          request.onsuccess?.call(request, new Event("success"));
        }, 0);
        return request;
      },
      deleteDatabase: () => {
        const request = {} as IDBOpenDBRequest;
        setTimeout(() => request.onsuccess?.call(request, new Event("success")), 0);
        return request;
      },
    };
    const g = globalThis as unknown as { indexedDB?: unknown };
    const before = g.indexedDB;
    g.indexedDB = factory;
    try {
      await openMediaDatabase(pendingUploadsDatabaseName("org_2", "usr_2"));
      expect(asked).toEqual([2]);
      expect(stored).toBe(2);
      expect(made).toEqual(["kept"]);
      expect(removed).toEqual([]);
      expect([...stores].sort()).toEqual(["kept", "pending"]);
    } finally {
      await wipeMediaDatabases(factory);
      g.indexedDB = before;
    }
  });
});
