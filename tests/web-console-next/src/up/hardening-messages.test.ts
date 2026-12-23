import { SECURITY_HEADERS } from "@web-console-next/lib/csp";
import { AttachmentCache } from "@web-console-next/lib/up/attachments";
import { captureProblem } from "@web-console-next/lib/up/media/capture-errors";
import type { TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ApiError, ASHA, BEN, CHIARA, CryptoFailure, addDevice, advance, clockNow, connect, settle, stopAll, thread, type TestDevice } from "./chat-harness";

// up-hardening HD-10: a message is not lost and not sent against the
// person's wishes. What this device cannot keep stays with the server; what
// the person deleted before it went does not go; one send that has to wait
// does not hold up the others, and does not wait for ever; a message sent
// again keeps its timer; the expiry sweep reads the store only when
// something is due.

afterEach(() => stopAll());

const people = [
  { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" as const },
  { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" as const },
  { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" as const },
];

const bodies = async (device: TestDevice, conversationId: string) => (await thread(device, conversationId)).map((m) => `${m.kind}:${m.body ?? ""}`);

/** Make sends to some conversations fail until told otherwise. */
function faultySends(device: TestDevice) {
  const real = device.api.sendMessage.bind(device.api);
  const state = { fail: null as null | ((conversationId: string) => Error | null), calls: [] as string[] };
  device.api.sendMessage = async (conversationId, body, idempotencyKey) => {
    state.calls.push(conversationId);
    const error = state.fail?.(conversationId);
    if (error) throw error;
    return real(conversationId, body, idempotencyKey);
  };
  return state;
}

const offline = () => new ApiError(0, "network_error", {});

describe("HD-10: what this device cannot keep stays with the server", () => {
  it.each(["store_closed", "worker_failed", "storage_unavailable", "corrupt_state"])(
    "an envelope that met %s is not recorded, not acknowledged, and arrives when the store is back",
    async (code) => {
      const server = new FakeUpServer(people);
      const reports: (string | null)[] = [];
      const asha = await addDevice(server, ASHA);
      const ben = await addDevice(server, BEN, { onStorage: (failure) => reports.push(failure) });
      await settle([asha, ben]);
      const conv = await asha.messenger.openDirect(BEN);
      ben.crypto.failDecrypt.push(code);
      await asha.messenger.sendText(conv.id, "do not lose me");
      await settle([asha, ben]);

      // Nothing was written for it: no "could not be decrypted" in its place.
      expect(ben.store.conversation(conv.id) ? await bodies(ben, conv.id) : []).toEqual([]);
      expect(server.mailboxes.get(ben.deviceId)?.length).toBe(1);
      expect(reports).toEqual([code]);

      // The next connection brings it again, and this time it is kept.
      ben.socket!.stop();
      connect(server, ben);
      await settle([asha, ben]);
      expect(await bodies(ben, conv.id)).toEqual(["text:do not lose me"]);
      expect(server.mailboxes.get(ben.deviceId)?.length ?? 0).toBe(0);
      expect(reports).toEqual([code, null]);
    },
  );

  it("a message that really cannot be read is still recorded as such, and acknowledged", async () => {
    const server = new FakeUpServer(people);
    const reports: (string | null)[] = [];
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN, { onStorage: (failure) => reports.push(failure) });
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    ben.crypto.failDecrypt.push("invalid_message");
    await asha.messenger.sendText(conv.id, "garbled on the way");
    await settle([asha, ben]);
    expect((await thread(ben, conv.id)).map((m) => m.kind)).toEqual(["undecryptable"]);
    expect(server.mailboxes.get(ben.deviceId)?.length ?? 0).toBe(0);
    expect(reports).toEqual([]);
  });
});

describe("HD-10: the outbox", () => {
  it("a message deleted here before it was sent is not sent", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sends = faultySends(asha);
    sends.fail = () => offline();
    const message = await asha.messenger.sendText(conv.id, "second thoughts");
    await settle([asha]);
    expect(asha.store.outbox().map((entry) => entry.id)).toEqual([message.id]);

    await asha.messenger.deleteForMe(conv.id, message.id);
    expect(asha.store.outbox()).toEqual([]);

    sends.fail = null;
    const before = sends.calls.length;
    asha.messenger.pump();
    await settle([asha, ben]);
    expect(sends.calls.length).toBe(before);
    expect(ben.store.conversation(conv.id) ? await bodies(ben, conv.id) : []).toEqual([]);
  });

  it("a send that has to wait does not hold up other chats, and keeps its own chat in order", async () => {
    const server = new FakeUpServer(people);
    // Arrivals a moment apart, so the order they are shown in is the order they were sent in.
    let arrival = Date.now();
    server.now = () => new Date((arrival += 10));
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    await settle([asha, ben, chiara]);
    const withBen = await asha.messenger.openDirect(BEN);
    const withChiara = await asha.messenger.openDirect(CHIARA);
    const sends = faultySends(asha);
    sends.fail = (conversationId) => (conversationId === withBen.id ? new ApiError(503, "unavailable", {}) : null);

    await asha.messenger.sendText(withBen.id, "one");
    await asha.messenger.sendText(withBen.id, "two");
    await asha.messenger.sendText(withChiara.id, "hello Chiara");
    await settle([asha, ben, chiara]);

    expect(await bodies(chiara, withChiara.id)).toEqual(["text:hello Chiara"]);
    expect(ben.store.conversation(withBen.id) ? await bodies(ben, withBen.id) : []).toEqual([]);
    // "two" was never tried ahead of "one".
    expect(asha.store.outbox().map((entry) => (entry.payload as TextPayload).body)).toEqual(["one", "two"]);
    expect((await thread(asha, withBen.id)).map((m) => m.status)).toEqual(["pending", "pending"]);

    sends.fail = null;
    asha.messenger.pump();
    await settle([asha, ben, chiara]);
    expect(await bodies(ben, withBen.id)).toEqual(["text:one", "text:two"]);
    expect(asha.store.outbox()).toEqual([]);
  });

  it("waits out a dead network, but not for ever: past the deadline the message shows as failed", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sends = faultySends(asha);
    sends.fail = () => offline();
    const message = await asha.messenger.sendText(conv.id, "into the void");
    await settle([asha]);
    // Many tries later it is still waiting: being offline does not count against it.
    expect(sends.calls.length).toBeGreaterThan(12);
    expect((await asha.store.message(message.id))?.status).toBe("pending");
    expect(asha.store.outbox()).toHaveLength(1);

    advance(8 * 24 * 3_600_000);
    asha.messenger.pump();
    await settle([asha]);
    expect((await asha.store.message(message.id))?.status).toBe("failed");
    expect(asha.store.outbox()).toEqual([]);

    // "Try again" is a new wait.
    sends.fail = null;
    await asha.messenger.retry(message.id);
    await settle([asha, ben]);
    expect(await bodies(ben, conv.id)).toEqual(["text:into the void"]);
  });

  it("stops after a bounded number of tries that fail for a reason of their own", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "first, so a session exists");
    await settle([asha, ben]);

    const encrypt = asha.crypto.encrypt.bind(asha.crypto);
    let refusals = 0;
    asha.crypto.encrypt = async () => {
      refusals++;
      throw new CryptoFailure("invalid_message");
    };
    const message = await asha.messenger.sendText(conv.id, "cannot be sealed");
    await settle([asha], 200);
    expect((await asha.store.message(message.id))?.status).toBe("failed");
    expect(asha.store.outbox()).toEqual([]);
    expect(refusals).toBe(12);

    asha.crypto.encrypt = encrypt;
    await asha.messenger.retry(message.id);
    await settle([asha, ben]);
    expect((await bodies(ben, conv.id)).at(-1)).toBe("text:cannot be sealed");
  });

  it("a message sent again keeps the timer it was written under", async () => {
    const server = new FakeUpServer(people);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.setDisappearing(conv.id, 3600);
    await settle([asha, ben]);
    const sends = faultySends(asha);
    sends.fail = () => new ApiError(403, "forbidden", {});
    const message = await asha.messenger.sendText(conv.id, "gone in an hour");
    await settle([asha]);
    expect((await asha.store.message(message.id))?.status).toBe("failed");
    expect(message.expiresAt).toBeDefined();

    sends.fail = null;
    await asha.messenger.retry(message.id);
    expect((asha.store.outbox()[0]!.payload as TextPayload).expiresInSeconds).toBe(3600);
    await settle([asha, ben]);
    const received = (await thread(ben, conv.id)).find((m) => m.body === "gone in an hour");
    expect(received?.expiresAt).toBeDefined();
  });
});

describe("HD-10: the expiry sweep", () => {
  it("reads the store only when something is due", async () => {
    const server = new FakeUpServer(people);
    // The server stamps arrivals with the same clock the devices read.
    server.now = () => new Date(clockNow());
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sweep = ben.store.sweepExpiredMessages.bind(ben.store);
    let looks = 0;
    ben.store.sweepExpiredMessages = async (nowIso) => {
      looks++;
      return sweep(nowIso);
    };

    // The first sweep looks; with nothing that expires, the next ones do not.
    await ben.messenger.pruneExpired();
    expect(looks).toBe(1);
    for (let i = 0; i < 10; i++) await ben.messenger.pruneExpired();
    expect(looks).toBe(1);

    // A message with a timer arrives: still nothing to read the store for until it is due.
    await asha.messenger.setDisappearing(conv.id, 3600);
    await asha.messenger.sendText(conv.id, "gone in an hour");
    await settle([asha, ben]);
    expect(await bodies(ben, conv.id)).toContain("text:gone in an hour");
    for (let i = 0; i < 10; i++) await ben.messenger.pruneExpired();
    expect(looks).toBe(1);

    // Due: one look removes it, and with nothing left the sweeps are idle again.
    advance(3601_000);
    const removed: string[][] = [];
    ben.messenger.subscribe((event) => {
      if (event.type === "removed") removed.push(event.ids);
    });
    await ben.messenger.pruneExpired();
    expect(looks).toBe(2);
    expect(removed).toHaveLength(1);
    expect((await bodies(ben, conv.id)).filter((b) => b.startsWith("text:"))).toEqual([]);
    for (let i = 0; i < 10; i++) await ben.messenger.pruneExpired();
    expect(looks).toBe(2);

    // Now and then it looks anyway, for what another window may have stored.
    advance(6 * 60_000);
    await ben.messenger.pruneExpired();
    expect(looks).toBe(3);
  });
});

describe("HD-10: opened attachments are not kept without bound", () => {
  function cacheOf(limits: { maxEntries: number; maxBytes: number }) {
    const made: string[] = [];
    const revoked: string[] = [];
    const cache = new AttachmentCache(
      async () => {
        throw new Error("no downloads in this test");
      },
      () => {
        made.push(`blob:${made.length + 1}`);
        return made.at(-1)!;
      },
      (url) => void revoked.push(url),
      limits,
    );
    const ref = (digest: string) => ({ digest }) as Parameters<AttachmentCache["url"]>[0];
    const open = async (digest: string, bytes = 10) => {
      cache.seed(digest, new Blob([new Uint8Array(bytes)]));
      return cache.url(ref(digest));
    };
    return { cache, made, revoked, ref, open };
  }

  it("past the count, lets go of the one used longest ago and revokes its URL", async () => {
    const { cache, revoked, ref, open } = cacheOf({ maxEntries: 3, maxBytes: 1_000_000 });
    const a = await open("a");
    const b = await open("b");
    await open("c");
    expect(revoked).toEqual([]);
    // "a" is used again, so "b" is now the oldest.
    expect(await cache.url(ref("a"))).toBe(a);
    await open("d");
    expect(revoked).toEqual([b]);
    expect(cache.size.entries).toBe(3);
  });

  it("past the bytes, lets go of the oldest until it fits", async () => {
    const { cache, revoked, open } = cacheOf({ maxEntries: 100, maxBytes: 250 });
    const first = await open("a", 100);
    const second = await open("b", 100);
    await open("c", 100);
    expect(revoked).toEqual([first]);
    await open("d", 200);
    expect(revoked).toEqual([first, second, "blob:3"]);
    expect(cache.size).toEqual({ entries: 1, bytes: 200 });
  });

  it("does not let go of what a view is showing, until the view is gone", async () => {
    const { cache, revoked, open } = cacheOf({ maxEntries: 1, maxBytes: 1_000_000 });
    const shown = await open("shown");
    const release = cache.retain("shown");
    const other = await open("other");
    // Over the bound, and the only thing not on screen is the newest: it goes, not what is shown.
    expect(revoked).toEqual([other]);
    release();
    expect(revoked).toEqual([other]);
    // No longer on screen: the next one in takes its place.
    await open("third");
    expect(revoked).toEqual([other, shown]);
    expect(cache.size.entries).toBe(1);
  });

  it("revokes at once when the message is gone, and everything when the provider goes", async () => {
    const { cache, revoked, made, open } = cacheOf({ maxEntries: 10, maxBytes: 1_000_000 });
    const gone = await open("gone");
    cache.retain("gone");
    await open("kept-1");
    await open("kept-2");
    cache.forget("gone");
    expect(revoked).toEqual([gone]);
    cache.dispose();
    expect([...revoked].sort()).toEqual([...made].sort());
    expect(cache.size).toEqual({ entries: 0, bytes: 0 });
  });
});

describe("HD-10: the microphone and the camera", () => {
  it("the page may use its own camera and microphone, and nothing embedded may", () => {
    // geolocation=(self) since up-actions AC-8: this origin may ask where the device is when the member shares a location.
    expect(SECURITY_HEADERS["Permissions-Policy"]).toBe("camera=(self), geolocation=(self), microphone=(self), payment=(), usb=()");
  });

  it("says what went wrong, and where to allow it on the device in hand", () => {
    const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    expect(captureProblem("microphone", denied, "web")).toBe("Up isn't allowed to use the microphone. Allow it in the browser's site settings, then try again.");
    expect(captureProblem("microphone", denied, "ios")).toBe("Up isn't allowed to use the microphone. Turn it on in Settings › Up › Microphone.");
    expect(captureProblem("camera", denied, "ios")).toBe("Up isn't allowed to use the camera. Turn it on in Settings › Up › Camera.");
    expect(captureProblem("camera", denied, "android")).toBe("Up isn't allowed to use the camera. Turn it on in Settings › Apps › Up › Permissions.");
    expect(captureProblem("microphone", Object.assign(new Error(), { name: "NotFoundError" }), "web")).toBe("This device has no microphone Up can use.");
    expect(captureProblem("camera", Object.assign(new Error(), { name: "NotReadableError" }), "android")).toBe(
      "The camera is being used by something else. Close it there and try again.",
    );
    expect(captureProblem("microphone", new Error("?"), "web")).toBe("Up can't use the microphone right now.");
    expect(captureProblem("microphone", undefined, "web")).toBe("Up can't use the microphone right now.");
  });
});
