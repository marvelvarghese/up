/**
 * up-safety SF-5: knowing when a contact's devices change.
 *
 * A direct chat says when the other person links a new device (same security
 * code, so nothing used to show), and a group says when a member's security
 * code changed (it used to be said in the direct chat only).
 */
import { MAX_REMEMBERED_DEVICES, observeDevices } from "@web-console-next/lib/up/safety/device-changes";
import { previewOf, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { layoutThread } from "@web-console-next/lib/up/thread-layout";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread } from "./chat-harness";

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
}

afterEach(() => {
  stopAll();
});

const kinds = async (device: Parameters<typeof thread>[0], id: string) => (await thread(device, id)).map((m) => m.kind);

describe("what seeing a list of devices means", () => {
  it("the first list is only remembered; later, only what was not seen before is new", () => {
    expect(observeDevices(undefined, ["a", "b"])).toEqual({ devices: ["a", "b"], added: [], changed: true });
    expect(observeDevices(["a", "b"], ["b", "a"])).toEqual({ devices: ["a", "b"], added: [], changed: false });
    expect(observeDevices(["a", "b"], ["a", "c", "c"])).toEqual({ devices: ["a", "b", "c"], added: ["c"], changed: true });
    // A device that went away and came back is not announced twice: what was seen stays seen.
    expect(observeDevices(["a", "b", "c"], ["a"])).toEqual({ devices: ["a", "b", "c"], added: [], changed: false });
    // Bounded.
    const many = Array.from({ length: MAX_REMEMBERED_DEVICES + 10 }, (_, i) => `d${i}`);
    expect(observeDevices(undefined, many).devices).toHaveLength(MAX_REMEMBERED_DEVICES);
    expect(observeDevices(many.slice(0, MAX_REMEMBERED_DEVICES), ["new"]).devices.at(-1)).toBe("new");
  });
});

describe("how the notices read", () => {
  const notice = (kind: "device_added" | "identity_changed"): StoredMessage =>
    ({ id: "n1", conversationId: "cnv_1", sortAt: "2026-12-23T10:00:00.000Z", sentAt: "2026-12-23T10:00:00.000Z", kind, senderUserId: BEN, subjectUserId: BEN, mine: false }) as StoredMessage;
  const names = (userId: string) => (userId === BEN ? "Ben Okafor" : "Someone");

  it("in the chat list's preview, worded from whose it is", () => {
    expect(previewOf(notice("device_added"), names)).toBe("Ben Okafor linked a new device");
    expect(previewOf(notice("identity_changed"), names)).toBe("Ben Okafor's security code changed");
  });

  it("a notice is never run together with the messages around it", () => {
    const text = { ...notice("device_added"), id: "t1", kind: "text" as const, body: "hi" } as StoredMessage;
    const items = layoutThread([text, { ...notice("device_added"), sortAt: "2026-12-23T10:00:01.000Z" }, { ...text, id: "t2", sortAt: "2026-12-23T10:00:02.000Z" }], new Date("2026-12-23T12:00:00.000Z"));
    const rows = items.filter((item) => item.type !== "date") as Array<{ firstOfRun: boolean; lastOfRun: boolean }>;
    expect(rows.map((row) => [row.firstOfRun, row.lastOfRun])).toEqual([
      [true, true],
      [true, true],
      [true, true],
    ]);
  });
});

describe("a new device under the same security code", () => {
  it("is said once in the direct chat when the member next writes to them", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "hello");
    await settle([asha, ben]);
    expect(asha.store.contact(BEN)?.devices).toEqual([ben.deviceId]);
    const code = (await asha.messenger.safetyNumber(BEN))?.display;

    const benLaptop = await addDevice(s, BEN, { sameIdentityAs: ben });
    await asha.messenger.sendText(conversation.id, "are you there?");
    await settle([asha, ben, benLaptop]);

    const items = await thread(asha, conversation.id);
    // Written when the session with the new device starts, so it follows the message that found it.
    expect(items.map((m) => m.kind)).toEqual(["text", "text", "device_added"]);
    expect(items[2]).toMatchObject({ subjectUserId: BEN, mine: false });
    expect(asha.store.contact(BEN)?.devices).toEqual([ben.deviceId, benLaptop.deviceId]);
    // Their security code did not change, and nothing is held up.
    expect((await asha.messenger.safetyNumber(BEN))?.display).toBe(code);
    expect(asha.store.contact(BEN)?.change).toBeNull();
    expect((await thread(benLaptop, conversation.id)).map((m) => m.body)).toEqual(["are you there?"]);

    // Said once: more messages, and messages from the new device, add nothing.
    await asha.messenger.sendText(conversation.id, "again");
    await benLaptop.messenger.sendText(conversation.id, "from the laptop");
    await settle([asha, ben, benLaptop]);
    expect((await kinds(asha, conversation.id)).filter((kind) => kind === "device_added")).toHaveLength(1);
  });

  it("is said when the first thing from the new device is a message it sent", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "hello");
    await settle([asha, ben]);

    const benLaptop = await addDevice(s, BEN, { sameIdentityAs: ben });
    await benLaptop.messenger.openDirect(ASHA);
    await benLaptop.messenger.sendText(conversation.id, "new laptop");
    await settle([asha, ben, benLaptop]);

    const items = await thread(asha, conversation.id);
    // The notice sits just before the message that showed the device.
    expect(items.map((m) => m.kind)).toEqual(["text", "device_added", "text"]);
    expect(items[2]?.body).toBe("new laptop");
  });

  it("devices that were there from the start are not announced", async () => {
    const s = server();
    const ashaPhone = await addDevice(s, ASHA);
    const ashaLaptop = await addDevice(s, ASHA, { sameIdentityAs: ashaPhone });
    const ben = await addDevice(s, BEN);
    const all = [ashaPhone, ashaLaptop, ben];
    // Ben first hears from the phone, then from the laptop, then writes to both.
    const conversation = await ashaPhone.messenger.openDirect(BEN);
    await ashaPhone.messenger.sendText(conversation.id, "from my phone");
    await settle(all);
    await ashaLaptop.messenger.sendText(conversation.id, "from my laptop");
    await settle(all);
    await ben.messenger.sendText(conversation.id, "hello both");
    await settle(all);
    expect(await kinds(ben, conversation.id)).toEqual(["text", "text", "text"]);
    expect(new Set(ben.store.contact(ASHA)?.devices)).toEqual(new Set([ashaPhone.deviceId, ashaLaptop.deviceId]));
  });

  it("the member's own new device is not announced to them", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "hello");
    await settle([asha, ben]);
    const ashaLaptop = await addDevice(s, ASHA, { sameIdentityAs: asha });
    await asha.messenger.sendText(conversation.id, "now with a laptop");
    await settle([asha, ashaLaptop, ben]);
    expect(await kinds(asha, conversation.id)).toEqual(["text", "text"]);
    expect(asha.store.contact(ASHA)).toBeNull();
    // Ben is told, in his chat with her, as soon as his device next talks to hers (a receipt is enough), and once.
    await ben.messenger.sendText(conversation.id, "nice");
    await settle([asha, ashaLaptop, ben]);
    const bens = await thread(ben, conversation.id);
    expect(bens.filter((m) => m.kind === "device_added")).toMatchObject([{ subjectUserId: ASHA }]);
    expect(bens.filter((m) => m.kind === "text")).toHaveLength(3);
  });

  it("a store from before this (a contact with no devices noted) announces nothing until a whole list has been seen", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "hello");
    await settle([asha, ben]);
    // As an older store has it: the contact, without `devices`.
    const older = { ...asha.store.contact(BEN)! };
    delete older.devices;
    await asha.store.commit({ contacts: [older] });
    expect(asha.store.contact(BEN)?.devices).toBeUndefined();

    const benLaptop = await addDevice(s, BEN, { sameIdentityAs: ben });
    await benLaptop.messenger.openDirect(ASHA);
    await benLaptop.messenger.sendText(conversation.id, "new laptop");
    await settle([asha, ben, benLaptop]);
    // Nothing to compare with: no notice, and one device alone is not taken for the whole list.
    expect(await kinds(asha, conversation.id)).toEqual(["text", "text"]);
    await asha.messenger.sendText(conversation.id, "noted");
    await settle([asha, ben, benLaptop]);
    expect(await kinds(asha, conversation.id)).toEqual(["text", "text", "text"]);
    expect(new Set(asha.store.contact(BEN)?.devices)).toEqual(new Set([ben.deviceId, benLaptop.deviceId]));
  });
});

describe("a changed security code", () => {
  it("is not also called a new device: one notice, the security code's", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "before");
    await settle([asha, ben]);

    const benAgain = await addDevice(s, BEN); // a new identity
    await benAgain.messenger.openDirect(ASHA);
    await benAgain.messenger.sendText(conversation.id, "new browser");
    await settle([asha, benAgain]);
    await asha.messenger.sendText(conversation.id, "welcome back");
    await settle([asha, benAgain]);
    const seen = await kinds(asha, conversation.id);
    expect(seen.filter((kind) => kind === "identity_changed")).toHaveLength(1);
    expect(seen.filter((kind) => kind === "device_added")).toEqual([]);
    expect(seen.filter((kind) => kind === "text")).toHaveLength(3);
    // The device is remembered all the same, so it is not announced later either.
    expect(asha.store.contact(BEN)?.devices).toContain(benAgain.deviceId);
  });

  it("is said in every group shared with them, as well as in the direct chat", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const direct = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(direct.id, "hello");
    const trip = await asha.messenger.createGroup({ name: "Trip", memberIds: [BEN, CHIARA] });
    const other = await asha.messenger.createGroup({ name: "Without Ben", memberIds: [CHIARA] });
    await asha.messenger.sendText(trip.id, "in the group");
    await settle([asha, ben, chiara]);
    const tripBefore = (await kinds(asha, trip.id)).length;
    const otherBefore = await kinds(asha, other.id);

    const benAgain = await addDevice(s, BEN); // a new identity
    await benAgain.messenger.openDirect(ASHA);
    await benAgain.messenger.sendText(direct.id, "new browser");
    await settle([asha, benAgain, chiara]);

    expect(await kinds(asha, direct.id)).toEqual(["text", "identity_changed", "text"]);
    const tripNow = await thread(asha, trip.id);
    expect(tripNow).toHaveLength(tripBefore + 1);
    expect(tripNow.at(-1)).toMatchObject({ kind: "identity_changed", subjectUserId: BEN });
    // A group he is not in says nothing.
    expect(await kinds(asha, other.id)).toEqual(otherBefore);
    // The group's row in the chat list is not marked unread by a notice.
    expect(asha.store.conversation(trip.id)?.unread).toBe(0);
  });
});
