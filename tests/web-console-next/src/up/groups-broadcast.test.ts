// up-groups GR-6: broadcast lists. A list is kept on the member's devices; a
// message to it is a separate direct message to each person, and nothing a
// recipient or the server sees says there is a list.
import {
  MAX_BROADCAST_MEMBERS,
  broadcastList,
  broadcastLists,
  broadcastSent,
  deleteBroadcastList,
  parseBroadcastList,
  saveBroadcastList,
  sendBroadcast,
} from "@web-console-next/lib/up/groups/broadcast";
import {
  applyOwnSync,
  deleteBroadcastListEverywhere,
  saveBroadcastListEverywhere,
  setStatusAudienceEverywhere,
  type OwnSyncPayload,
} from "@web-console-next/lib/up/groups/own-sync";
import { readStatusAudience } from "@web-console-next/lib/up/groups/status-audience";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore } from "@web-console-next/lib/up/message-store";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { decodePayload, encodePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";

function server(): FakeUpServer {
  const created = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
    { userId: DAVE, displayName: "Dave Patel", email: "dave@example.com", role: "viewer" },
  ]);
  created.now = () => new Date(tick());
  return created;
}

const chats = (device: TestDevice) =>
  visibleConversations(device.store.conversations(), { filter: "all", query: "", activeId: null, nameOf: () => "" });

afterEach(() => stopAll());

describe("GR-6 a broadcast list is kept on the device", () => {
  it("is saved sealed, read back when the store opens again, changed and deleted", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "test.broadcast");
    let n = 0;
    const host = {
      userId: ASHA,
      store,
      now: () => tick(),
      newId: () => (++n).toString(16).padStart(32, "0"),
      serial: <T>(work: () => Promise<T>) => work(),
    };
    expect(broadcastLists(store)).toEqual([]);
    const list = await saveBroadcastList(host, { name: "  Sailing crew  ", memberIds: [BEN, CHIARA, BEN, ASHA] });
    expect(list).toMatchObject({ name: "Sailing crew", memberIds: [BEN, CHIARA] });
    await saveBroadcastList(host, { name: "Allotment", memberIds: [DAVE] });
    expect(broadcastLists(store).map((l) => l.name)).toEqual(["Allotment", "Sailing crew"]);

    // At rest: ciphertext, with no name or member id readable.
    const raw = [...backend.raw.settings.values()].map((record) => Buffer.from(record.ciphertext).toString("latin1")).join("");
    expect(raw).not.toContain("Sailing");
    expect(raw).not.toContain(BEN);

    const reopened = await MessageStore.open(backend, "test.broadcast");
    expect(broadcastList(reopened, list.id)).toMatchObject({ name: "Sailing crew", memberIds: [BEN, CHIARA] });

    const changed = await saveBroadcastList(host, { id: list.id, name: "Sailing crew", memberIds: [BEN] });
    expect(changed.memberIds).toEqual([BEN]);
    expect(changed.updatedAt > list.updatedAt).toBe(true);
    await deleteBroadcastList(host, list.id);
    expect(broadcastLists(store).map((l) => l.name)).toEqual(["Allotment"]);
    expect(broadcastList(store, list.id)).toBeNull();
  });

  it("needs a name and at least one other person, and holds the limit", async () => {
    const store = await MessageStore.open(memoryBackend(), "test.limits");
    const host = { userId: ASHA, store, now: () => tick(), newId: () => "a".repeat(32), serial: <T>(work: () => Promise<T>) => work() };
    await expect(saveBroadcastList(host, { name: " ", memberIds: [BEN] })).rejects.toThrow(/name/);
    await expect(saveBroadcastList(host, { name: "Just me", memberIds: [ASHA] })).rejects.toThrow(/at least one/);
    const many = Array.from({ length: MAX_BROADCAST_MEMBERS + 1 }, (_, i) => `usr_${i.toString(16).padStart(32, "0")}`);
    await expect(saveBroadcastList(host, { name: "Everyone", memberIds: many })).rejects.toThrow(/at most/);
    await expect(saveBroadcastList(host, { id: "b".repeat(32), name: "Ghost", memberIds: [BEN] })).rejects.toThrow(/not on this device/);
    expect(parseBroadcastList({ id: "x", name: "n", memberIds: [BEN], updatedAt: "2026-12-23T00:00:00.000Z" })).toBeNull();
    expect(parseBroadcastList({ id: "a".repeat(32), name: "n", memberIds: [], updatedAt: "2026-12-23T00:00:00.000Z" })).toBeNull();
    expect(parseBroadcastList({ id: "a".repeat(32), name: "", memberIds: [], updatedAt: "2026-12-23T00:00:00.000Z", deleted: true })).not.toBeNull();
  });
});

describe("GR-6 sending to a list", () => {
  it("arrives in each person's direct chat as an ordinary message; nobody sees the list or each other", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const dave = await addDevice(s, DAVE);
    const all = [asha, ben, chiara, dave];
    const list = await saveBroadcastListEverywhere(asha.messenger.groups, { name: "Sailing crew", memberIds: [BEN, CHIARA] });

    const sendsBefore = s.sends.length;
    const sent = await sendBroadcast(asha.messenger.groups, asha.messenger, list.id, "  Sailing at six on Saturday  ");
    await settle(all);

    expect(sent).toMatchObject({ body: "Sailing at six on Saturday", failed: [] });
    expect(sent.copies.map((copy) => copy.userId)).toEqual([BEN, CHIARA]);
    // Separate messages: different ids, each in its own direct conversation.
    expect(new Set(sent.copies.map((copy) => copy.messageId)).size).toBe(2);
    expect(new Set(sent.copies.map((copy) => copy.conversationId)).size).toBe(2);

    for (const [device, other] of [[ben, CHIARA], [chiara, BEN]] as const) {
      const direct = device.store.directConversationWith(ASHA)!;
      const messages = await thread(device, direct.id);
      expect(messages.map((m) => m.body)).toEqual(["Sailing at six on Saturday"]);
      // Exactly what a direct message from Asha looks like: nothing marks it, and nothing names the list or the other person.
      const [message] = messages;
      expect(Object.keys(message!).sort()).toEqual(["body", "conversationId", "id", "kind", "mine", "senderUserId", "sentAt", "sortAt"].sort());
      expect(JSON.stringify(message)).not.toContain(other);
      expect(JSON.stringify(device.store.conversations())).not.toContain(other);
      expect(chats(device).map((c) => c.kind)).toEqual(["direct"]);
      expect(device.store.setting("broadcast-lists")).toBeUndefined();
    }
    // Dave is on no list and got nothing.
    expect(dave.store.conversations()).toEqual([]);

    // What the wire carried to them is a plain text: the same fields as any message, and no list.
    const carried = s.sends
      .slice(sendsBefore)
      .flatMap((send) => send.body.envelopes)
      .filter((envelope) => envelope.deviceId === ben.deviceId || envelope.deviceId === chiara.deviceId)
      .map((envelope) => decodePayload(Buffer.from((JSON.parse(Buffer.from(envelope.ciphertext, "base64").toString("utf8")) as { pt: string }).pt, "base64")))
      .filter((payload) => payload.kind === "text");
    expect(carried).toHaveLength(2);
    for (const payload of carried) {
      expect(Object.keys(payload).sort()).toEqual(["body", "conversationId", "id", "kind", "sentAt", "v"]);
      expect(JSON.stringify(payload)).not.toMatch(/Sailing crew|broadcast/);
    }
    // And the server, which never saw the list, saw two sends to two direct conversations.
    expect(JSON.stringify([...s.conversations.values()])).not.toMatch(/Sailing crew|broadcast/);
    expect([...s.conversations.values()].every((conversation) => conversation.kind === "direct")).toBe(true);

    // The sending device remembers the message once, under the list.
    expect(broadcastSent(asha.store, list.id)).toEqual([sent]);
    // A reply comes back in the direct chat, to Asha alone.
    await ben.messenger.sendText(ben.store.directConversationWith(ASHA)!.id, "I'm in");
    await settle(all);
    expect((await thread(asha, sent.copies[0]!.conversationId)).map((m) => m.body)).toEqual(["Sailing at six on Saturday", "I'm in"]);
    expect(await thread(chiara, chiara.store.directConversationWith(ASHA)!.id)).toHaveLength(1);
  });

  it("skips someone who has left the workspace and says so; fails if it reaches nobody", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const gone = "usr_00000000000000000000000000009999";
    const list = await saveBroadcastList(asha.messenger.groups, { name: "Mixed", memberIds: [BEN, gone] });
    const sent = await sendBroadcast(asha.messenger.groups, asha.messenger, list.id, "Hello");
    await settle([asha, ben]);
    expect(sent.copies.map((copy) => copy.userId)).toEqual([BEN]);
    expect(sent.failed).toEqual([gone]);

    const lonely = await saveBroadcastList(asha.messenger.groups, { name: "Gone", memberIds: [gone] });
    await expect(sendBroadcast(asha.messenger.groups, asha.messenger, lonely.id, "Hello")).rejects.toThrow(/anyone/);
    await expect(sendBroadcast(asha.messenger.groups, asha.messenger, list.id, "   ")).rejects.toThrow(/text/);
    await expect(sendBroadcast(asha.messenger.groups, asha.messenger, "c".repeat(32), "Hello")).rejects.toThrow(/not on this device/);
  });
});

describe("GR-6 a member's own devices share their lists and their Status audience", () => {
  it("sends a list, a change and a deletion to the member's other device, and to nobody else", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const all = [asha, ashaTwo, ben];
    // A conversation to carry the notes in.
    const direct = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(direct.id, "Hi Ben");
    await settle(all);

    const sendsBefore = s.sends.length;
    const list = await saveBroadcastListEverywhere(asha.messenger.groups, { name: "Sailing crew", memberIds: [BEN, CHIARA] });
    await settle(all);
    expect(broadcastLists(ashaTwo.store)).toEqual([list]);
    // The note went to Asha's other device alone, marked as such; Ben's device got nothing and holds no list.
    const notes = s.sends.slice(sendsBefore).filter((send) => send.userId === ASHA);
    expect(notes).toHaveLength(1);
    expect((notes[0]!.body as { ownDevicesOnly?: boolean }).ownDevicesOnly).toBe(true);
    expect(notes[0]!.body.envelopes.map((envelope) => envelope.deviceId)).toEqual([ashaTwo.deviceId]);
    expect(ben.store.setting("broadcast-lists")).toBeUndefined();

    // A change made on the other device comes back; then a deletion.
    await saveBroadcastListEverywhere(ashaTwo.messenger.groups, { id: list.id, name: "Sailing crew (Sat)", memberIds: [BEN] });
    await settle(all);
    expect(broadcastLists(asha.store).map((l) => [l.name, l.memberIds])).toEqual([["Sailing crew (Sat)", [BEN]]]);
    await deleteBroadcastListEverywhere(asha.messenger.groups, list.id);
    await settle(all);
    expect(broadcastLists(ashaTwo.store)).toEqual([]);
  });

  it("keeps the newer copy, and ignores a note from anyone but the member", async () => {
    const store = await MessageStore.open(memoryBackend(), "test.sync");
    const base = { id: "a".repeat(32), name: "Crew", memberIds: [BEN] };
    const newer = { ...base, name: "Crew two", updatedAt: "2026-12-23T12:00:00.000Z" };
    const older = { ...base, updatedAt: "2026-12-23T10:00:00.000Z" };
    await store.commit({ settings: applyOwnSync(store, { type: "broadcast-list", list: newer })! });
    expect(applyOwnSync(store, { type: "broadcast-list", list: older })).toBeNull();
    expect(applyOwnSync(store, { type: "broadcast-list", list: newer })).toBeNull();
    // A deletion that is older than the copy held does not delete it; a newer one does.
    expect(applyOwnSync(store, { type: "broadcast-list", list: { ...base, name: "", memberIds: [], deleted: true, updatedAt: older.updatedAt } })).toBeNull();
    await store.commit({
      settings: applyOwnSync(store, { type: "broadcast-list", list: { ...base, name: "", memberIds: [], deleted: true, updatedAt: "2026-12-23T13:00:00.000Z" } })!,
    });
    expect(broadcastLists(store)).toEqual([]);
    // …and the deleted list does not come back from a device that had not heard.
    expect(applyOwnSync(store, { type: "broadcast-list", list: newer })).toBeNull();

    // From another member: acked and ignored.
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const direct = await ben.messenger.openDirect(ASHA);
    const forged: OwnSyncPayload = {
      v: 1,
      kind: "own-sync",
      id: "f".repeat(32),
      conversationId: direct.id,
      sentAt: new Date().toISOString(),
      change: { type: "broadcast-list", list: { ...base, name: "Planted", updatedAt: "2026-12-23T12:00:00.000Z" } },
    };
    expect(decodePayload(encodePayload(forged))).toEqual(forged);
    // A modified client sends it to Asha's device as it would a message (its own client would only ever send it to itself).
    await ben.messenger.sendText(direct.id, "Hello");
    await settle([asha, ben]);
    const sealed = await ben.crypto.encrypt({ name: ASHA, deviceId: asha.deviceNumber }, encodePayload(forged));
    const answer = s.route(
      BEN,
      "POST",
      `/conversations/${direct.id}/messages`,
      new URLSearchParams(),
      { senderDeviceId: ben.deviceId, envelopes: [{ deviceId: asha.deviceId, type: sealed.messageType, ciphertext: Buffer.from(sealed.body).toString("base64") }] },
      "forged-own-sync",
    );
    expect(answer).toMatchObject({ data: expect.anything() });
    await settle([asha, ben]);
    // It arrived and was acked like any envelope, and changed nothing.
    expect(s.mailboxes.get(asha.deviceId)).toEqual([]);
    expect(broadcastLists(asha.store)).toEqual([]);
  });

  it("carries the Status audience to the member's other device", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const all = [asha, ashaTwo, ben];
    const direct = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(direct.id, "Hi Ben");
    await settle(all);

    await setStatusAudienceEverywhere(asha.messenger.groups, { mode: "only", userIds: [BEN] });
    await settle(all);
    expect(readStatusAudience(ashaTwo.store)).toEqual({ mode: "only", userIds: [BEN] });
    expect(readStatusAudience(ben.store)).toEqual({ mode: "everyone" });

    await setStatusAudienceEverywhere(ashaTwo.messenger.groups, { mode: "everyone" });
    await settle(all);
    expect(readStatusAudience(asha.store)).toEqual({ mode: "everyone" });
  });

  it("reads a change it does not know as an unknown kind", () => {
    const later = { v: 1, kind: "own-sync", id: "0".repeat(32), conversationId: `cnv_${"0".repeat(32)}`, sentAt: "2026-12-23T00:00:00.000Z", change: { type: "something-later" } };
    expect(decodePayload(encodePayload(later as never))).toMatchObject({ kind: "unknown", sentKind: "own-sync" });
  });
});
