import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import { canForward, forwardMessages, messagesAsText } from "@web-console-next/lib/up/actions/forward";
import type { StoredMessage } from "@web-console-next/lib/up/message-store";
import { WireError, decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
  s.now = () => new Date(tick());
  return s;
}

afterEach(() => {
  stopAll();
});

function bucketFor(devices: TestDevice[]) {
  const bucket = new Map<string, Uint8Array>();
  const uploads: string[] = [];
  const deletes: string[] = [];
  for (const device of devices) {
    device.api.uploadAttachment = async (ciphertext) => {
      const id = `att_${(uploads.length + 1).toString(16).padStart(32, "0")}`;
      uploads.push(id);
      bucket.set(id, new Uint8Array(ciphertext));
      return { id };
    };
    device.api.deleteAttachment = async (id) => {
      deletes.push(id);
      if (!bucket.delete(id)) throw Object.assign(new Error("not_found"), { status: 404 });
    };
  }
  return { bucket, uploads, deletes };
}

describe("AC-3 wire: the forwarded mark on a text", () => {
  const text: TextPayload = {
    v: 1,
    kind: "text",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    body: "Ferry leaves at nine",
    forwarded: true,
  };

  it("round-trips; false is the same as absent; anything else is refused", () => {
    expect(decodePayload(encodePayload(text))).toEqual(text);
    const plain = { ...text };
    delete plain.forwarded;
    expect(decodePayload(encodePayload({ ...text, forwarded: false }))).toEqual(plain);
    expect(decodePayload(encodePayload(plain))).toEqual(plain);
    expect(() => decodePayload(encodePayload({ ...text, forwarded: "yes" } as unknown as TextPayload))).toThrow(WireError);
  });
});

describe("AC-3: forwarding", () => {
  it("passes a text and a photo on to another chat and a group, marked forwarded, with no second upload", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    const { bucket, uploads } = bucketFor(all);
    await settle(all);
    const withAsha = await ben.messenger.openDirect(ASHA);
    const group = await ben.messenger.createGroup({ name: "Pier", memberIds: [ASHA, CHIARA] });
    await asha.messenger.openDirect(BEN);
    await settle(all);

    // Asha tells Ben; Ben reacts; Asha sends a photo replying to her own text.
    const text = await asha.messenger.sendText(withAsha.id, "Ferry leaves at nine");
    await settle(all);
    await ben.messenger.sendReaction(withAsha.id, text.id, "👍");
    const photo = await asha.messenger.sendAttachment(
      withAsha.id,
      { bytes: new Uint8Array(64).fill(5), kind: "image", mime: "image/png", name: "timetable.png" },
      { caption: "The timetable", replyTo: { messageId: text.id, senderUserId: ASHA, excerpt: "Ferry leaves at nine" } },
    );
    await settle(all);
    expect(uploads).toHaveLength(1);

    // Ben forwards both to Chiara (no chat with her yet) and to the group.
    const originals = (await thread(ben, withAsha.id)).filter((m) => m.kind === "text");
    const outcome = await forwardMessages(ben.messenger, originals, [{ userId: CHIARA }, { conversationId: group.id }]);
    expect(outcome).toEqual({ sent: 4, failed: [] });
    await settle(all);

    // No second upload: the forwards point at the ciphertext Asha uploaded.
    expect(uploads).toHaveLength(1);
    expect(bucket.size).toBe(1);

    const direct = chiara.store.directConversationWith(BEN)!;
    for (const conversationId of [direct.id, group.id]) {
      const got = (await thread(chiara, conversationId)).filter((m) => m.kind === "text");
      expect(got.map((m) => m.body)).toEqual(["Ferry leaves at nine", "The timetable"]);
      for (const message of got) {
        expect(message.forwarded).toBe(true);
        // It is Ben's message now: not Asha's name, not her reply quote, not the reactions.
        expect(message.senderUserId).toBe(BEN);
        expect(message.replyTo).toBeUndefined();
        expect(message.reactions).toBeUndefined();
        expect(message.id).not.toBe(text.id);
      }
      // The reference as the server knows it (the id it gave when Asha's device uploaded), key and all.
      expect(got[1]!.attachment).toEqual((await asha.store.message(photo.message.id))!.attachment);
      expect(got[1]!.attachment).toMatchObject({ key: photo.attachment.key, digest: photo.attachment.digest });
    }
    // Asha is in the group: her copy is marked too. The originals are not.
    expect((await thread(asha, group.id)).filter((m) => m.forwarded)).toHaveLength(2);
    expect((await asha.store.message(text.id))?.forwarded).toBeUndefined();
    // Ben's own copies say Forwarded as well.
    expect((await thread(ben, group.id)).filter((m) => m.forwarded && m.mine)).toHaveLength(2);
  });

  it("skips what cannot be forwarded, reports a chat that cannot be opened, and keeps the mark when a failed send is retried", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const conv = await asha.messenger.openDirect(BEN);
    const kept = await asha.messenger.sendText(conv.id, "Keep this");
    const taken = await asha.messenger.sendText(conv.id, "Take this back");
    await settle(all);
    await deleteForEveryone(asha.messenger.actions, conv.id, taken.id);
    await asha.messenger.setDisappearing(conv.id, 3600);
    await settle(all);

    const everything = await thread(ben, conv.id);
    expect(everything.map(canForward)).toEqual([true, false, false]);
    // One's own photo that has not left yet names nothing on the server: not yet. Someone else's, or once sent: yes.
    const photo = { ...everything[0]!, mine: true, attachment: { kind: "image", id: "att_1", key: "k", digest: "d", mime: "image/png", size: 1 } as NonNullable<(typeof everything)[number]["attachment"]> };
    expect(canForward({ ...photo, status: "pending" })).toBe(false);
    expect(canForward({ ...photo, status: "failed" })).toBe(false);
    expect(canForward({ ...photo, status: "sent" })).toBe(true);
    expect(canForward({ ...photo, mine: false })).toBe(true);
    const nobody = "usr_00000000000000000000000000000404";
    s.sendFaults.push({ status: 422, code: "validation_failed" });
    const outcome = await forwardMessages(ben.messenger, everything, [{ userId: nobody }, { userId: CHIARA }]);
    expect(outcome).toEqual({ sent: 1, failed: [{ userId: nobody }] });
    await settle(all);

    // The server refused the forward for good: "Try again" sends it, still marked.
    const direct = ben.store.directConversationWith(CHIARA)!;
    const [failed] = await thread(ben, direct.id);
    expect(failed).toMatchObject({ body: kept.body, forwarded: true, status: "failed" });
    await ben.messenger.retry(failed!.id);
    await settle(all);
    const [arrived] = (await thread(chiara, direct.id)).filter((m) => m.kind === "text");
    expect(arrived).toMatchObject({ body: "Keep this", forwarded: true });
  });

  it("deleting the original for everyone leaves the file on the server while a forward of it is on this device", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    const { bucket, deletes } = bucketFor(all);
    await settle(all);
    const conv = await asha.messenger.openDirect(BEN);
    const photo = await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(64).fill(9), kind: "image", mime: "image/png" });
    await settle(all);
    const uploadedId = (await asha.store.message(photo.message.id))!.attachment!.id;
    // Handed the message as it was when it was written, before its upload: the forward still names the uploaded file.
    await forwardMessages(asha.messenger, [photo.message], [{ userId: CHIARA }]);
    await settle(all);

    await deleteForEveryone(asha.messenger.actions, conv.id, photo.message.id);
    await settle(all);
    expect((await ben.store.message(photo.message.id))?.deletedBy).toBe(ASHA);
    // Chiara's forwarded copy still opens: the upload is still there.
    expect(deletes).toEqual([]);
    expect(bucket.size).toBe(1);

    // Once the forward is deleted for everyone too, nothing uses the file: it goes.
    const direct = asha.store.directConversationWith(CHIARA)!;
    const [forward] = await thread(asha, direct.id);
    await deleteForEveryone(asha.messenger.actions, direct.id, forward!.id);
    await settle(all);
    expect(deletes).toEqual([uploadedId]);
    expect(bucket.size).toBe(0);
  });
});

describe("AC-3: copying several messages as text", () => {
  const message = (patch: Partial<StoredMessage>): StoredMessage => ({
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_1",
    sortAt: "2026-12-23T10:42:00.000Z",
    sentAt: "2026-12-23T10:42:00.000Z",
    kind: "text",
    senderUserId: ASHA,
    mine: false,
    body: "Hello",
    ...patch,
  });
  const names = (id: string) => (id === ASHA ? "Asha Rao" : "Ben Okafor");

  it("one message is its text; several are a line each with the time and the name; what says nothing is left out", () => {
    expect(messagesAsText([message({})], names)).toBe("Hello");
    const text = messagesAsText(
      [
        message({}),
        message({ id: "1".repeat(32), kind: "group_event", body: "Asha added Ben" }),
        message({ id: "2".repeat(32), deletedBy: ASHA, body: "" }),
        message({ id: "3".repeat(32), senderUserId: BEN, body: "Hi Asha", sentAt: "2026-12-23T10:43:00.000Z" }),
      ],
      names,
      "en-GB",
    );
    const lines = text.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[23\/12\/2026, \d\d:42\] Asha Rao: Hello$/);
    expect(lines[1]).toMatch(/^\[23\/12\/2026, \d\d:43\] Ben Okafor: Hi Asha$/);
  });
});

describe("AC-3: a forwarded attachment whose upload is gone", () => {
  it("a download the server answers 404 or 410 is 'gone'; anything else stays an error to retry", async () => {
    const { AttachmentGone, GONE_TEXT, asGone, isGone } = await import("@web-console-next/lib/up/actions/gone");
    expect(isGone(asGone({ status: 404 }))).toBe(true);
    expect(isGone(asGone({ status: 410 }))).toBe(true);
    const offline = new Error("network");
    expect(asGone(offline)).toBe(offline);
    expect(isGone(asGone({ status: 500 }))).toBe(false);
    expect(isGone(asGone(null))).toBe(false);
    expect(isGone(new AttachmentGone())).toBe(true);
    expect(GONE_TEXT).toBe("No longer available");
  });
});
