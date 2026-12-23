// up-groups GR-2: who may send and who may edit, held by every device
// against the roles the server holds. Three members' real Messengers over
// the in-process fake server (chat-harness).
import { editMessage } from "@web-console-next/lib/up/actions/edit";
import { groupNoticeLines } from "@web-console-next/lib/up/groups/notices";
import { changeGroupAdmins } from "@web-console-next/lib/up/groups/roles";
import { DEFAULT_GROUP_SETTINGS, groupSettings, mayEditGroup, mayPost, setGroupSettings } from "@web-console-next/lib/up/groups/settings";
import { receivedStateExtras, setGroupDescription } from "@web-console-next/lib/up/groups/state";
import type { ConversationRecord, StoredMessage } from "@web-console-next/lib/up/message-store";
import { WireError, decodePayload, encodePayload, newMessageId, type GroupStatePayload, type WirePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";
const NAMES: Record<string, string> = { [ASHA]: "Asha", [BEN]: "Ben", [CHIARA]: "Chiara", [DAVE]: "Dave" };

async function threeInAGroup() {
  const server = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
    { userId: DAVE, displayName: "Dave Patel", email: "dave@example.com", role: "viewer" },
  ]);
  // The server's clock never stamps two envelopes alike, so a thread's order is the order things were sent in.
  server.now = () => new Date(tick());
  const asha = await addDevice(server, ASHA);
  const ben = await addDevice(server, BEN);
  const chiara = await addDevice(server, CHIARA);
  await settle([asha, ben, chiara]);
  const group = await asha.messenger.createGroup({ name: "Harbour Crew", memberIds: [BEN, CHIARA] });
  await settle([asha, ben, chiara]);
  return { server, asha, ben, chiara, id: group.id, all: [asha, ben, chiara] };
}

const settingsOf = (device: TestDevice, id: string) => groupSettings(device.store.conversation(id)!);
const bodies = async (device: TestDevice, id: string) => (await thread(device, id)).filter((m) => m.kind === "text").map((m) => m.body);
const notices = async (device: TestDevice, id: string) => (await thread(device, id)).filter((m) => m.kind === "group_event");
const lines = (message: StoredMessage, selfId: string) => groupNoticeLines(message, { selfId, nameOf: (id) => NAMES[id] ?? "Someone" });

/** Send a payload this member's own client would refuse to send (a modified client). */
async function forge(device: TestDevice, payload: WirePayload): Promise<void> {
  await device.store.commit({
    outbox: [{ id: payload.id, conversationId: payload.conversationId, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }],
  });
  device.messenger.pump();
}

const forgedText = (id: string, body: string): WirePayload => ({
  v: 1,
  kind: "text",
  id: newMessageId(),
  conversationId: id,
  sentAt: new Date().toISOString(),
  body,
});

function forgedState(device: TestDevice, id: string, patch: Partial<GroupStatePayload>): GroupStatePayload {
  const conversation = device.store.conversation(id)!;
  return {
    v: 1,
    kind: "group-state",
    id: newMessageId(),
    conversationId: id,
    sentAt: new Date().toISOString(),
    revision: (conversation.groupStateRevision ?? 0) + 1,
    name: conversation.groupName ?? "Group",
    photo: null,
    ...patch,
  };
}

afterEach(() => {
  stopAll();
});

describe("GR-2 wire: settings in the group state", () => {
  const base = {
    v: 1 as const,
    kind: "group-state" as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    revision: 3,
    name: "Harbour Crew",
    photo: null,
  };

  it("round-trips the settings and the event that changed them, and refuses anything else", () => {
    const state: GroupStatePayload = { ...base, settings: { send: "admins", edit: "everyone" }, event: { type: "settings_changed", send: "admins" } };
    expect(decodePayload(encodePayload(state))).toEqual(state);
    const both: GroupStatePayload = { ...base, settings: { send: "everyone", edit: "admins" }, event: { type: "settings_changed", send: "everyone", edit: "admins" } };
    expect(decodePayload(encodePayload(both))).toEqual(both);
    expect(() => decodePayload(encodePayload({ ...base, settings: { send: "nobody", edit: "admins" } } as never))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, settings: { send: "admins" } } as never))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, event: { type: "settings_changed" } } as never))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, event: { type: "settings_changed", edit: "some" } } as never))).toThrow(WireError);
  });

  it("is everyone sends, admins edit, until a state says otherwise; a state without settings changes none", () => {
    const fresh = { kind: "group", memberRoles: { [ASHA]: "admin", [BEN]: "member" } } as unknown as ConversationRecord;
    expect(groupSettings(fresh)).toEqual(DEFAULT_GROUP_SETTINGS);
    expect([mayPost(fresh, BEN), mayEditGroup(fresh, BEN), mayEditGroup(fresh, ASHA)]).toEqual([true, false, true]);
    const closed = { ...fresh, groupSettings: { send: "admins", edit: "everyone" } } as ConversationRecord;
    expect([mayPost(closed, BEN), mayPost(closed, ASHA), mayEditGroup(closed, BEN)]).toEqual([false, true, true]);
    // An older client's state, and a member's state where everyone may edit, leave the settings alone.
    expect(receivedStateExtras(closed, base, false, "all")).toEqual({});
    expect(receivedStateExtras(closed, { ...base, settings: { send: "everyone", edit: "everyone" } }, false, "details")).toEqual({});
    expect(receivedStateExtras(closed, { ...base, settings: { send: "everyone", edit: "admins" } }, false, "all")).toEqual({
      groupSettings: { send: "everyone", edit: "admins" },
    });
  });
});

describe("GR-2 only admins send", () => {
  it("closes the group to everyone else: their own client refuses, and every device drops a modified client's post", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    await ben.messenger.sendText(id, "Before the change");
    await settle(all);

    await setGroupSettings(asha.messenger.groups, id, { send: "admins" });
    await settle(all);
    for (const device of all) expect(settingsOf(device, id)).toEqual({ send: "admins", edit: "admins" });
    expect(JSON.stringify([...server.conversations.values()])).not.toContain("admins\"");
    const notice = (await notices(ben, id)).at(-1)!;
    expect(notice.groupEvent).toEqual({ type: "settings_changed", send: "admins" });
    expect(lines(notice, BEN)).toEqual(["Asha changed this group so that only admins can send messages"]);
    expect(lines((await notices(asha, id)).at(-1)!, ASHA)).toEqual(["You changed this group so that only admins can send messages"]);

    // Ben's own client will not send.
    await expect(ben.messenger.sendText(id, "Let me in")).rejects.toThrow(/Only admins/);

    // A modified client sends anyway: the server takes it (it cannot read it), and nobody shows it.
    const before = { unread: chiara.store.conversation(id)!.unread, last: chiara.store.conversation(id)!.last };
    const sends = server.sends.length;
    await forge(ben, forgedText(id, "Posted by a modified client"));
    await settle(all);
    expect(server.sends.length).toBeGreaterThan(sends);
    for (const device of [asha, chiara]) expect(await bodies(device, id)).toEqual(["Before the change"]);
    expect(chiara.store.conversation(id)!.unread).toBe(before.unread);
    expect(chiara.store.conversation(id)!.last).toEqual(before.last);
    // Nothing is left waiting: the envelope was acked like any other.
    expect(server.mailboxes.get(chiara.deviceId) ?? []).toEqual([]);

    // An admin's message arrives as ever.
    await asha.messenger.sendText(id, "An announcement");
    await settle(all);
    expect(await bodies(ben, id)).toContain("An announcement");
    expect(await bodies(chiara, id)).toContain("An announcement");
  });

  it("still takes a reaction, and refuses an edit that would rewrite an old message into a new post", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    const old = await ben.messenger.sendText(id, "Ben's old message");
    const announcement = await asha.messenger.sendText(id, "An announcement");
    await settle(all);
    await setGroupSettings(asha.messenger.groups, id, { send: "admins" });
    await settle(all);

    await ben.messenger.sendReaction(id, announcement.id, "👍");
    await settle(all);
    expect((await chiara.store.message(announcement.id))?.reactions).toEqual({ [BEN]: "👍" });

    await editMessage(ben.messenger.actions, id, old.id, "Rewritten into a post");
    await settle(all);
    expect((await asha.store.message(old.id))?.body).toBe("Ben's old message");
    expect((await chiara.store.message(old.id))?.body).toBe("Ben's old message");
  });

  it("opens again for someone made an admin, and for everyone when the setting is turned back", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    await setGroupSettings(asha.messenger.groups, id, { send: "admins" });
    await changeGroupAdmins(asha.messenger.groups, id, { promote: [BEN] });
    await settle(all);
    await ben.messenger.sendText(id, "From the new admin");
    await settle(all);
    expect(await bodies(chiara, id)).toEqual(["From the new admin"]);
    await expect(chiara.messenger.sendText(id, "Me too")).rejects.toThrow(/Only admins/);

    await setGroupSettings(ben.messenger.groups, id, { send: "everyone" });
    await settle(all);
    await chiara.messenger.sendText(id, "Open again");
    await settle(all);
    expect(await bodies(asha, id)).toEqual(["From the new admin", "Open again"]);
  });

  it("reads the server's roles before refusing, at most once a minute, so a device with stale roles takes a new admin's post", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    await setGroupSettings(asha.messenger.groups, id, { send: "admins" });
    await settle(all);
    tick();
    // Ben becomes an admin and nobody tells Chiara's device (the notice is still on its way).
    server.updateRoles(ASHA, id, { promote: [BEN] });
    await ben.messenger.syncConversations();
    const reads = () => chiara.api.calls.filter((call) => call === `GET /conversations/${id}`).length;
    const before = reads();
    await ben.messenger.sendText(id, "I am an admin now");
    await settle(all);
    expect(await bodies(chiara, id)).toEqual(["I am an admin now"]);
    expect(chiara.store.conversation(id)?.memberRoles?.[BEN]).toBe("admin");
    expect(reads()).toBe(before + 1);

    // Ben is dismissed and, with a modified client, floods the group: every post is dropped, and the
    // server is not asked again for each one (its roles were read less than a minute ago).
    await changeGroupAdmins(asha.messenger.groups, id, { demote: [BEN] });
    await settle(all);
    const again = reads();
    for (let i = 0; i < 3; i++) await forge(ben, forgedText(id, `Flood ${i}`));
    await settle(all);
    expect(await bodies(chiara, id)).toEqual(["I am an admin now"]);
    expect(await bodies(asha, id)).toEqual(["I am an admin now"]);
    expect(reads()).toBeLessThanOrEqual(again + 1);
  });

  it("is an admin's to set: a member's own client refuses, and a modified client's settings change nothing and show nothing", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    await setGroupSettings(asha.messenger.groups, id, { send: "admins" });
    await settle(all);
    await expect(setGroupSettings(ben.messenger.groups, id, { send: "everyone" })).rejects.toThrow(/admin/i);

    const before = (await notices(chiara, id)).length;
    await forge(ben, forgedState(ben, id, { settings: { send: "everyone", edit: "everyone" }, event: { type: "settings_changed", send: "everyone", edit: "everyone" } }));
    await settle(all);
    for (const device of [asha, chiara]) expect(settingsOf(device, id)).toEqual({ send: "admins", edit: "admins" });
    expect((await notices(chiara, id)).length).toBe(before);
  });

  it("gives the settings to a member added later", async () => {
    const { server, asha, id, all } = await threeInAGroup();
    const dave = await addDevice(server, DAVE);
    await setGroupSettings(asha.messenger.groups, id, { send: "admins", edit: "everyone" });
    await asha.messenger.addGroupMembers(id, [DAVE]);
    await settle([...all, dave]);
    expect(settingsOf(dave, id)).toEqual({ send: "admins", edit: "everyone" });
    await expect(dave.messenger.sendText(id, "Hello")).rejects.toThrow(/Only admins/);
  });
});

describe("GR-2 who can edit the name, photo and description", () => {
  it("is admins until an admin says everyone; then a member's changes are taken, and never the settings", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    await expect(ben.messenger.updateGroupInfo(id, { name: "Ben's" })).rejects.toThrow(/admin/i);

    // A modified client's rename is not taken, and since GR-2 not announced either.
    const before = (await notices(chiara, id)).length;
    await forge(ben, forgedState(ben, id, { name: "Hijacked", event: { type: "renamed", name: "Hijacked" } }));
    await settle(all);
    expect(chiara.store.conversation(id)?.groupName).toBe("Harbour Crew");
    expect((await notices(chiara, id)).length).toBe(before);

    await setGroupSettings(asha.messenger.groups, id, { edit: "everyone" });
    await settle(all);
    expect(lines((await notices(ben, id)).at(-1)!, BEN)).toEqual(["Asha changed this group so that everyone can edit its name, photo and description"]);

    await ben.messenger.updateGroupInfo(id, { name: "Ben's Crew" });
    await setGroupDescription(ben.messenger.groups, id, "Ben wrote this");
    await settle(all);
    for (const device of [asha, chiara]) {
      expect(device.store.conversation(id)?.groupName).toBe("Ben's Crew");
      expect(device.store.conversation(id)?.groupDescription).toBe("Ben wrote this");
    }
    expect(lines((await notices(chiara, id)).at(-1)!, CHIARA)).toEqual(["Ben changed the group description"]);

    // A member's state carries settings too; nobody takes them from it.
    await forge(ben, forgedState(ben, id, { name: "Ben's Crew", settings: { send: "admins", edit: "admins" } }));
    await settle(all);
    for (const device of [asha, chiara]) expect(settingsOf(device, id)).toEqual({ send: "everyone", edit: "everyone" });

    await setGroupSettings(asha.messenger.groups, id, { edit: "admins" });
    await settle(all);
    await expect(ben.messenger.updateGroupInfo(id, { name: "Again" })).rejects.toThrow(/admin/i);
  });
});
