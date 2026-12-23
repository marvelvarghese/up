import { DELETE_WINDOW_MS, canDeleteForEveryone, deleteForEveryone, deletedLabel } from "@web-console-next/lib/up/actions/delete";
import { editMessage } from "@web-console-next/lib/up/actions/edit";
import type { DeletePayload } from "@web-console-next/lib/up/actions/wire";
import { previewOf, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { WireError, decodePayload, encodePayload, newMessageId } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
  // One clock for the server and the devices, so "newer" and "within 48 hours" mean the same everywhere.
  s.now = () => new Date(tick());
  return s;
}

afterEach(() => {
  stopAll();
});

/** Queue a payload on a device as if its member had sent it, and let it go out. */
async function inject(device: TestDevice, payload: DeletePayload): Promise<void> {
  await device.store.commit({
    outbox: [{ id: payload.id, conversationId: payload.conversationId, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }],
  });
  device.messenger.pump();
}

const forged = (conversationId: string, targetId: string): DeletePayload => ({
  v: 1,
  kind: "delete",
  id: newMessageId(),
  conversationId,
  sentAt: new Date(tick()).toISOString(),
  targetId,
});

/** A bucket standing in for the attachment store, with every delete recorded. */
function bucketFor(devices: TestDevice[]) {
  const bucket = new Map<string, Uint8Array>();
  const deletes: { by: string; id: string }[] = [];
  for (const device of devices) {
    device.api.uploadAttachment = async (ciphertext) => {
      const id = `att_${(bucket.size + 1).toString(16).padStart(32, "0")}`;
      bucket.set(id, new Uint8Array(ciphertext));
      return { id };
    };
    device.api.deleteAttachment = async (id) => {
      deletes.push({ by: device.userId, id });
      if (!bucket.delete(id)) throw Object.assign(new Error("not_found"), { status: 404 });
    };
  }
  return { bucket, deletes };
}

describe("AC-2 wire: the delete payload", () => {
  const payload: DeletePayload = {
    v: 1,
    kind: "delete",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    targetId: "fedcba9876543210fedcba9876543210",
  };

  it("round-trips and refuses a malformed target", () => {
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
    expect(() => decodePayload(encodePayload({ ...payload, targetId: "env_1" }))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...payload, targetId: undefined } as unknown as DeletePayload))).toThrow(WireError);
  });
});

describe("AC-2: delete for everyone in a direct chat", () => {
  it("leaves a deleted mark on every device and removes the text, reactions, the quote in replies and the preview", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const all = [asha, ashaTwo, ben];
    await settle(all);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "The gate word is quayside");
    await settle(all);
    await ben.messenger.sendReaction(conv.id, sent.id, "👍");
    await ben.messenger.sendText(conv.id, "Got it", { replyTo: { messageId: sent.id, senderUserId: ASHA, excerpt: sent.body! } });
    await settle(all);
    const secret = await asha.messenger.sendText(conv.id, "And the safe word is lantern");
    await settle(all);

    expect(await deleteForEveryone(asha.messenger.actions, conv.id, sent.id)).toBe("deleted");
    expect(await deleteForEveryone(asha.messenger.actions, conv.id, secret.id)).toBe("deleted");
    await settle(all);

    for (const device of all) {
      const gone = (await device.store.message(sent.id))!;
      expect(gone.kind).toBe("text");
      expect(gone.deletedBy).toBe(ASHA);
      expect(gone.deletedAt).toBeDefined();
      expect(gone.body).toBeUndefined();
      expect(gone.reactions).toBeUndefined();
      expect(gone.senderUserId).toBe(ASHA);
      // Nothing of what it said is left anywhere in the thread or the list.
      const messages = await thread(device, conv.id);
      expect(JSON.stringify(messages)).not.toContain("quayside");
      expect(JSON.stringify(messages)).not.toContain("lantern");
      expect(JSON.stringify(device.store.conversation(conv.id))).not.toContain("lantern");
      const reply = messages.find((m) => m.body === "Got it")!;
      expect(reply.replyTo).toEqual({ messageId: sent.id, senderUserId: ASHA, excerpt: "" });
      expect(reply.quoteDeleted).toBe(true);
      // The last message is the deleted one: the list carries a marker, not a sentence.
      expect(device.store.conversation(conv.id)?.last).toMatchObject({ id: secret.id, preview: "", deleted: true });
      expect(await device.store.searchMessages("quayside")).toEqual([]);
      expect(await device.store.searchMessages("safe")).toEqual([]);
    }
    expect(asha.store.outbox()).toEqual([]);
    expect(previewOf((await ben.store.message(sent.id))!, () => "")).toBe("");
    // Worded when drawn, from who deleted it.
    expect(deletedLabel((await asha.store.message(sent.id))!, ASHA)).toBe("You deleted this message");
    expect(deletedLabel((await ben.store.message(sent.id))!, BEN)).toBe("This message was deleted");
  });

  it("a deleted message takes no reaction, edit or second delete afterwards", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Oops");
    await settle([asha, ben]);
    await deleteForEveryone(asha.messenger.actions, conv.id, sent.id);
    await settle([asha, ben]);
    const before = await ben.store.message(sent.id);

    expect(await ben.messenger.sendReaction(conv.id, sent.id, "😂")).toBeNull();
    await expect(editMessage(asha.messenger.actions, conv.id, sent.id, "Not oops")).rejects.toThrow();
    await expect(deleteForEveryone(asha.messenger.actions, conv.id, sent.id)).rejects.toThrow();
    await inject(asha, forged(conv.id, sent.id));
    await settle([asha, ben]);
    expect(await ben.store.message(sent.id)).toEqual(before);
  });

  it("removes the attachment from the server, by the device of the member who uploaded it", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const { bucket, deletes } = bucketFor([asha, ben]);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const { message } = await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(64).fill(7), kind: "image", mime: "image/png" });
    await settle([asha, ben]);
    expect(bucket.size).toBe(1);
    // The id the server gave it when it was uploaded (up-media MD-1 uploads after the message is stored).
    const attachment = (await asha.store.message(message.id))!.attachment!;

    await deleteForEveryone(asha.messenger.actions, conv.id, message.id);
    await settle([asha, ben]);

    expect(bucket.size).toBe(0);
    expect(deletes).toEqual([{ by: ASHA, id: attachment.id }]);
    for (const device of [asha, ben]) {
      const gone = await device.store.message(message.id);
      expect(gone?.attachment).toBeUndefined();
      expect(JSON.stringify(gone)).not.toContain(attachment.key);
    }
  });

  it("ignores a delete from the other member, and one the server took more than 48 hours after the message", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Mine to keep");
    await settle([asha, ben]);

    // Ben's app does not offer it; a client made to send it anyway changes nothing on Asha's device.
    await expect(deleteForEveryone(ben.messenger.actions, conv.id, sent.id)).rejects.toThrow(/48 hours/);
    await inject(ben, forged(conv.id, sent.id));
    await settle([asha, ben]);
    expect((await asha.store.message(sent.id))?.body).toBe("Mine to keep");
    expect(s.mailboxes.get(asha.deviceId)).toEqual([]);

    // Asha's own delete, reaching the server two days and an hour late: Ben keeps the message.
    const now = s.now;
    s.now = () => new Date(now().getTime() + DELETE_WINDOW_MS + 60 * 60 * 1000);
    await inject(asha, forged(conv.id, sent.id));
    await settle([asha, ben]);
    const kept = await ben.store.message(sent.id);
    expect(kept?.body).toBe("Mine to keep");
    expect(kept?.deletedBy).toBeUndefined();
  });

  it("offers it for one's own messages for 48 hours, and never for a notice or a message already deleted", () => {
    const direct = { id: "cnv_1", kind: "direct" as const, peerUserId: BEN, memberIds: [ASHA, BEN], devices: null, last: null, lastActivityAt: "", unread: 0, createdAt: "" };
    const mine: StoredMessage = {
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_1",
      sortAt: "2026-12-23T11:00:00.000Z",
      sentAt: "2026-12-23T11:00:00.000Z",
      kind: "text",
      senderUserId: ASHA,
      mine: true,
      body: "Hello",
      status: "sent",
    };
    const sentAt = Date.parse(mine.sentAt);
    expect(canDeleteForEveryone(mine, direct, ASHA, sentAt + DELETE_WINDOW_MS)).toBe(true);
    expect(canDeleteForEveryone(mine, direct, ASHA, sentAt + DELETE_WINDOW_MS + 1)).toBe(false);
    expect(canDeleteForEveryone({ ...mine, mine: false, senderUserId: BEN }, direct, ASHA, sentAt)).toBe(false);
    expect(canDeleteForEveryone({ ...mine, kind: "group_event" }, direct, ASHA, sentAt)).toBe(false);
    expect(canDeleteForEveryone({ ...mine, deletedBy: ASHA }, direct, ASHA, sentAt)).toBe(false);
    expect(canDeleteForEveryone(mine, null, ASHA, sentAt)).toBe(false);
    // A group's admin: any message, any time. A member: only their own, inside the window.
    const group = { ...direct, kind: "group" as const, peerUserId: null, memberIds: [ASHA, BEN], memberRoles: { [ASHA]: "admin" as const, [BEN]: "member" as const } };
    const bens = { ...mine, mine: false, senderUserId: BEN };
    expect(canDeleteForEveryone(bens, group, ASHA, sentAt + 10 * DELETE_WINDOW_MS)).toBe(true);
    expect(canDeleteForEveryone({ ...mine, mine: false }, group, BEN, sentAt)).toBe(false);
    expect(canDeleteForEveryone(bens, { ...group, left: true }, ASHA, sentAt)).toBe(false);
  });
});

describe("AC-2: a message that has not been sent yet", () => {
  it("is cancelled, not announced: nothing reaches the other member and the bubble is gone", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "Before");
    await settle([asha, ben]);

    // Written and deleted before the outbox has tried it.
    const waiting = await ben.messenger.sendText(conv.id, "Never mind");
    expect(ben.store.outbox().map((entry) => entry.id)).toContain(waiting.id);
    expect(await deleteForEveryone(ben.messenger.actions, conv.id, waiting.id)).toBe("cancelled");
    await settle([asha, ben]);

    expect(await ben.store.message(waiting.id)).toBeNull();
    expect(ben.store.outbox()).toEqual([]);
    expect(ben.store.conversation(conv.id)?.last?.preview).toBe("Before");
    // It never reached Asha: not as a message, and not as a "deleted" mark either.
    expect(await asha.store.message(waiting.id)).toBeNull();
    expect((await thread(asha, conv.id)).map((m) => m.body)).toEqual(["Before"]);
  });

  it("a send whose answer was lost is cancelled and a delete follows it, so a copy that did land is taken back", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "Before");
    await settle([asha, ben]);

    // The request lands and its answer is lost: Asha still shows a clock, Ben has the message.
    s.sendFaults.push("network");
    const sent = await asha.messenger.sendText(conv.id, "Wrong chat, sorry");
    await new Promise((resolve) => setTimeout(resolve, 2));
    await ben.messenger.idle();
    expect((await asha.store.message(sent.id))?.status).toBe("pending");
    expect(asha.store.outbox().find((entry) => entry.id === sent.id)?.attempt).not.toBeNull();

    expect(await deleteForEveryone(asha.messenger.actions, conv.id, sent.id)).toBe("deleted");
    await settle([asha, ben]);

    expect(asha.store.outbox()).toEqual([]);
    expect((await asha.store.message(sent.id))?.deletedBy).toBe(ASHA);
    const onBen = await ben.store.message(sent.id);
    expect(onBen?.deletedBy).toBe(ASHA);
    expect(onBen?.body).toBeUndefined();
    // The cancelled send was not repeated after the delete.
    expect((await thread(ben, conv.id)).filter((m) => m.body === "Wrong chat, sorry")).toEqual([]);
  });

  it("a photo deleted before it has been uploaded is never uploaded or sent, and one deleted mid-upload is taken off the server again", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const { bucket, deletes } = bucketFor([asha, ben]);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "Before");
    await settle([asha, ben]);

    // Offline: the photo waits, sealed, on Asha's device.
    const upload = asha.api.uploadAttachment!;
    let uploads = 0;
    asha.api.uploadAttachment = async () => {
      throw new TypeError("Failed to fetch");
    };
    const waiting = await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(64).fill(1), kind: "image", mime: "image/png" });
    await settle([asha, ben]);
    expect(await deleteForEveryone(asha.messenger.actions, conv.id, waiting.message.id)).toBe("cancelled");
    asha.api.uploadAttachment = async (ciphertext) => {
      uploads++;
      return upload(ciphertext);
    };
    asha.messenger.pump();
    await settle([asha, ben]);
    expect(uploads).toBe(0);
    expect(bucket.size).toBe(0);
    expect(await asha.store.message(waiting.message.id)).toBeNull();
    expect(asha.store.outbox()).toEqual([]);
    expect((await thread(ben, conv.id)).map((m) => m.body)).toEqual(["Before"]);

    // Online, but the upload is slow: deleted while the bytes are on their way.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    asha.api.uploadAttachment = async (ciphertext) => {
      await gate;
      return upload(ciphertext);
    };
    const slow = await asha.messenger.sendAttachment(conv.id, { bytes: new Uint8Array(64).fill(2), kind: "image", mime: "image/png" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await deleteForEveryone(asha.messenger.actions, conv.id, slow.message.id)).toBe("cancelled");
    release();
    await settle([asha, ben]);
    // The upload finished after the delete: its ciphertext is removed again, and nothing was sent.
    expect(bucket.size).toBe(0);
    expect(deletes).toEqual([{ by: ASHA, id: `att_${"1".padStart(32, "0")}` }]);
    expect(asha.store.outbox()).toEqual([]);
    expect((await thread(ben, conv.id)).map((m) => m.body)).toEqual(["Before"]);
  });

  it("a message the server refused is simply removed", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    s.sendFaults.push({ status: 422, code: "validation_failed" });
    const failed = await asha.messenger.sendText(conv.id, "Refused");
    await settle([asha, ben]);
    expect((await asha.store.message(failed.id))?.status).toBe("failed");
    const sends = s.sends.length;

    expect(await deleteForEveryone(asha.messenger.actions, conv.id, failed.id)).toBe("cancelled");
    await settle([asha, ben]);
    expect(await asha.store.message(failed.id)).toBeNull();
    expect(asha.store.conversation(conv.id)?.last).toBeNull();
    expect(s.sends.length).toBe(sends);
  });
});

describe("AC-2: delete for everyone in a group", () => {
  it("an admin deletes another member's message, any time; a member's attempt on someone else's is ignored by every client", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    const { bucket, deletes } = bucketFor(all);
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    const bens = await ben.messenger.sendAttachment(group.id, { bytes: new Uint8Array(64).fill(3), kind: "image", mime: "image/png" }, { caption: "Wrong photo" });
    const chiaras = await chiara.messenger.sendText(group.id, "Chiara's note");
    await settle(all);
    const uploadedId = (await ben.store.message(bens.message.id))!.attachment!.id;

    // Chiara is a member, not an admin: no offer, and a forged delete of Ben's message changes nothing anywhere.
    await expect(deleteForEveryone(chiara.messenger.actions, group.id, bens.message.id)).rejects.toThrow();
    await inject(chiara, forged(group.id, bens.message.id));
    await settle(all);
    for (const device of all) expect((await device.store.message(bens.message.id))?.body).toBe("Wrong photo");
    expect(bucket.size).toBe(1);

    // Asha is the admin, and it is well past 48 hours.
    const now = s.now;
    s.now = () => new Date(now().getTime() + 5 * DELETE_WINDOW_MS);
    expect(await deleteForEveryone(asha.messenger.actions, group.id, bens.message.id)).toBe("deleted");
    await settle(all);

    for (const device of all) {
      const gone = (await device.store.message(bens.message.id))!;
      expect(gone.deletedBy).toBe(ASHA);
      expect(gone.senderUserId).toBe(BEN);
      expect(gone.body).toBeUndefined();
      expect(gone.attachment).toBeUndefined();
      expect((await device.store.message(chiaras.id))?.body).toBe("Chiara's note");
    }
    // Ben uploaded the photo: his device deletes it from the server when the delete reaches it.
    expect(deletes).toEqual([{ by: BEN, id: uploadedId }]);
    expect(bucket.size).toBe(0);
    expect(deletedLabel((await ben.store.message(bens.message.id))!, BEN)).toBe("This message was deleted by an admin");
    expect(deletedLabel((await asha.store.message(bens.message.id))!, ASHA)).toBe("You deleted this message");

    // A member still deletes their own, inside the window.
    const again = await chiara.messenger.sendText(group.id, "Typo");
    await settle(all);
    expect(await deleteForEveryone(chiara.messenger.actions, group.id, again.id)).toBe("deleted");
    await settle(all);
    for (const device of all) expect((await device.store.message(again.id))?.deletedBy).toBe(CHIARA);
  });
});
