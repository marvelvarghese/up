import { EDIT_WINDOW_MS, canEdit, editMessage } from "@web-console-next/lib/up/actions/edit";
import type { EditPayload } from "@web-console-next/lib/up/actions/wire";
import type { StoredMessage } from "@web-console-next/lib/up/message-store";
import { MAX_TEXT_LENGTH, WireError, decodePayload, encodePayload, newMessageId } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopAll();
});

/** Queue a payload on a device as if its member had sent it, and let it go out. */
async function inject(device: TestDevice, payload: EditPayload): Promise<void> {
  await device.store.commit({
    outbox: [{ id: payload.id, conversationId: payload.conversationId, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }],
  });
  device.messenger.pump();
}

describe("AC-1 wire: the edit payload", () => {
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
  };
  const edit: EditPayload = { ...base, kind: "edit", targetId: "fedcba9876543210fedcba9876543210", body: "Dinner at eight?" };

  it("round-trips, padded like every other payload", () => {
    const bytes = encodePayload(edit);
    expect(bytes.length % 64).toBe(0);
    expect(decodePayload(bytes)).toEqual(edit);
  });

  it("refuses a malformed edit rather than applying it", () => {
    const bad = (patch: Record<string, unknown>) => () => decodePayload(encodePayload({ ...edit, ...patch } as EditPayload));
    expect(bad({ targetId: "nope" })).toThrow(WireError);
    expect(bad({ body: "" })).toThrow(WireError);
    expect(bad({ body: "x".repeat(MAX_TEXT_LENGTH + 1) })).toThrow(WireError);
    expect(bad({ body: 7 })).toThrow(WireError);
  });

  it("still reads a kind nobody knows as unknown", () => {
    const later = { ...base, kind: "hologram" } as unknown as EditPayload;
    expect(decodePayload(encodePayload(later))).toEqual({ ...base, kind: "unknown", sentKind: "hologram" });
  });
});

describe("AC-1: editing a sent message", () => {
  it("replaces the text on the recipient's device and on the sender's other device, marked edited", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    await settle([asha, ashaTwo, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Dinner at sevn?");
    await settle([asha, ashaTwo, ben]);

    const edited = await editMessage(asha.messenger.actions, conv.id, sent.id, "  Dinner at seven?  ");
    expect(edited?.body).toBe("Dinner at seven?");
    expect(edited?.editedAt).toBeDefined();
    await settle([asha, ashaTwo, ben]);

    for (const device of [asha, ashaTwo, ben]) {
      const stored = await device.store.message(sent.id);
      expect(stored?.body).toBe("Dinner at seven?");
      expect(stored?.editedAt).toBe(edited!.editedAt);
      // Still one message, in its place: an edit is not a new bubble.
      expect((await thread(device, conv.id)).filter((m) => m.kind === "text")).toHaveLength(1);
      // The chat list's preview and search follow.
      expect(device.store.conversation(conv.id)?.last?.preview).toBe("Dinner at seven?");
      expect((await device.store.searchMessages("seven")).map((m) => m.id)).toEqual([sent.id]);
      expect(await device.store.searchMessages("sevn")).toEqual([]);
    }
    // Ticks did not go backwards and nobody's unread count moved for the edit.
    expect((await asha.store.message(sent.id))?.status).toBe("delivered");
    expect(ben.store.conversation(conv.id)?.unread).toBe(1);
    // Nothing is left to send.
    expect(asha.store.outbox()).toEqual([]);
  });

  it("updates the quote of replies to the edited message, and leaves the preview alone when a newer message is last", async () => {
    const s = server();
    // One clock for the server and the devices, so "newer" means the same on both sides.
    s.now = () => new Date(tick());
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Meet at the old pier");
    await settle([asha, ben]);
    await ben.messenger.sendText(conv.id, "Which one?", { replyTo: { messageId: sent.id, senderUserId: ASHA, excerpt: sent.body! } });
    await settle([asha, ben]);

    await editMessage(asha.messenger.actions, conv.id, sent.id, "Meet at the new pier");
    await settle([asha, ben]);

    for (const device of [asha, ben]) {
      const reply = (await thread(device, conv.id)).find((m) => m.body === "Which one?");
      expect(reply?.replyTo?.excerpt).toBe("Meet at the new pier");
      expect(device.store.conversation(conv.id)?.last?.preview).toBe("Which one?");
    }
  });

  it("edits in a group reach every member", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    await settle([asha, ben, chiara]);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara]);
    const sent = await ben.messenger.sendText(group.id, "Bring the nets");
    await settle([asha, ben, chiara]);

    await editMessage(ben.messenger.actions, group.id, sent.id, "Bring the nets and the lamp");
    await settle([asha, ben, chiara]);

    for (const device of [asha, ben, chiara]) {
      const stored = await device.store.message(sent.id);
      expect(stored?.body).toBe("Bring the nets and the lamp");
      expect(stored?.editedAt).toBeDefined();
    }
  });

  it("ignores an edit from someone who is not the sender", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "I owe you ten");
    await settle([asha, ben]);

    // Ben's own app will not do it…
    await expect(editMessage(ben.messenger.actions, conv.id, sent.id, "I owe you a thousand")).rejects.toThrow(/24 hours/);
    // …and a client made to send the payload anyway changes nothing on Asha's device.
    await inject(ben, {
      v: 1,
      kind: "edit",
      id: newMessageId(),
      conversationId: conv.id,
      sentAt: new Date().toISOString(),
      targetId: sent.id,
      body: "I owe you a thousand",
    });
    await settle([asha, ben]);

    const stored = await asha.store.message(sent.id);
    expect(stored?.body).toBe("I owe you ten");
    expect(stored?.editedAt).toBeUndefined();
    // It was taken and acked like any message: nothing waits in Asha's mailbox.
    expect(s.mailboxes.get(asha.deviceId)).toEqual([]);
  });

  it("ignores an edit the server took more than 24 hours after the message", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "The tide is at six");
    await settle([asha, ben]);

    // Asha's edit is made in time but reaches the server a day and an hour late.
    const realNow = s.now;
    s.now = () => new Date(realNow().getTime() + EDIT_WINDOW_MS + 60 * 60 * 1000);
    await editMessage(asha.messenger.actions, conv.id, sent.id, "The tide is at nine");
    await settle([asha, ben]);

    const onBen = await ben.store.message(sent.id);
    expect(onBen?.body).toBe("The tide is at six");
    expect(onBen?.editedAt).toBeUndefined();
  });

  it("does not offer or accept an edit of one's own message after 24 hours, of a photo, or of someone else's", async () => {
    const now = Date.parse("2026-12-23T12:00:00.000Z");
    const mine: StoredMessage = {
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sortAt: "2026-12-23T11:00:00.000Z",
      sentAt: "2026-12-23T11:00:00.000Z",
      kind: "text",
      senderUserId: ASHA,
      mine: true,
      body: "Hello",
      status: "sent",
    };
    expect(canEdit(mine, now)).toBe(true);
    expect(canEdit(mine, Date.parse(mine.sentAt) + EDIT_WINDOW_MS)).toBe(true);
    expect(canEdit(mine, Date.parse(mine.sentAt) + EDIT_WINDOW_MS + 1)).toBe(false);
    expect(canEdit({ ...mine, mine: false }, now)).toBe(false);
    expect(canEdit({ ...mine, kind: "undecryptable" }, now)).toBe(false);
    expect(canEdit({ ...mine, status: "blocked" }, now)).toBe(false);
    expect(
      canEdit({ ...mine, attachment: { kind: "image", id: "att_1", key: "k", digest: "d", mime: "image/png", size: 1 } as NonNullable<StoredMessage["attachment"]> }, now),
    ).toBe(false);
  });

  it("applies the same edit once, and never an older edit over a newer one", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "One");
    await settle([asha, ben]);

    await editMessage(asha.messenger.actions, conv.id, sent.id, "Two");
    await settle([asha, ben]);
    const first = (await asha.store.message(sent.id))!;
    await editMessage(asha.messenger.actions, conv.id, sent.id, "Three");
    await settle([asha, ben]);
    const latest = (await ben.store.message(sent.id))!;
    expect(latest.body).toBe("Three");

    // The first edit arrives again (a retried send): freshly encrypted, the same payload.
    await inject(asha, { v: 1, kind: "edit", id: newMessageId(), conversationId: conv.id, sentAt: first.editedAt!, targetId: sent.id, body: "Two" });
    await settle([asha, ben]);
    expect(await ben.store.message(sent.id)).toEqual(latest);
    // And the latest one again.
    await inject(asha, { v: 1, kind: "edit", id: newMessageId(), conversationId: conv.id, sentAt: latest.editedAt!, targetId: sent.id, body: "Three" });
    await settle([asha, ben]);
    expect(await ben.store.message(sent.id)).toEqual(latest);
  });

  it("says nothing when the text is unchanged, and corrects a message that never left without sending an edit", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Same");
    await settle([asha, ben]);
    const sendsBefore = s.sends.length;
    expect(await editMessage(asha.messenger.actions, conv.id, sent.id, "Same")).toBeNull();
    await settle([asha, ben]);
    expect(s.sends.length).toBe(sendsBefore);
    await expect(editMessage(asha.messenger.actions, conv.id, sent.id, "   ")).rejects.toThrow(/needs some text/);

    // A message the server refused for good: correcting it queues nothing; "Try again" sends the new text.
    s.sendFaults.push({ status: 422, code: "validation_failed" });
    const failed = await asha.messenger.sendText(conv.id, "Helo");
    await settle([asha, ben]);
    expect((await asha.store.message(failed.id))?.status).toBe("failed");
    const corrected = await editMessage(asha.messenger.actions, conv.id, failed.id, "Hello");
    expect(corrected?.editedAt).toBeUndefined();
    expect(asha.store.outbox()).toEqual([]);
    await asha.messenger.retry(failed.id);
    await settle([asha, ben]);
    const arrived = await ben.store.message(failed.id);
    expect(arrived?.body).toBe("Hello");
    expect(arrived?.editedAt).toBeUndefined();
  });

  it("a device that has not got the message yet ignores its edit and still acks it", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "First");
    await settle([asha, ben]);
    await inject(asha, {
      v: 1,
      kind: "edit",
      id: newMessageId(),
      conversationId: conv.id,
      sentAt: new Date().toISOString(),
      targetId: newMessageId(),
      body: "About nothing",
    });
    await settle([asha, ben]);
    expect((await thread(ben, conv.id)).map((m) => m.body)).toEqual(["First"]);
    expect(s.mailboxes.get(ben.deviceId)).toEqual([]);
  });
});
