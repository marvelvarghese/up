// up-groups GR-1: a group's description and its admins. Three members' real
// Messengers over the in-process fake server (chat-harness).
import { MAX_GROUP_DESCRIPTION_LENGTH } from "@web-console-next/lib/up/groups/wire";
import { groupNoticeLines } from "@web-console-next/lib/up/groups/notices";
import { LEFT_RECHECK_MS, changeGroupAdmins, leaveGroup, mustNameSuccessor } from "@web-console-next/lib/up/groups/roles";
import { markGroupDescriptionSeen, receivedStateExtras, setGroupDescription } from "@web-console-next/lib/up/groups/state";
import type { ConversationRecord, StoredMessage } from "@web-console-next/lib/up/message-store";
import { WireError, decodePayload, encodePayload, newMessageId, type GroupEvent, type GroupStatePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";
const NAMES: Record<string, string> = { [ASHA]: "Asha", [BEN]: "Ben", [CHIARA]: "Chiara", [DAVE]: "Dave" };

function server4(): FakeUpServer {
  const server = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
    { userId: DAVE, displayName: "Dave Patel", email: "dave@example.com", role: "viewer" },
  ]);
  // The server's clock never stamps two envelopes alike, so a thread's order is the order things were sent in.
  server.now = () => new Date(tick());
  return server;
}

async function threeInAGroup() {
  const server = server4();
  const asha = await addDevice(server, ASHA);
  const ben = await addDevice(server, BEN);
  const chiara = await addDevice(server, CHIARA);
  await settle([asha, ben, chiara]);
  const group = await asha.messenger.createGroup({ name: "Harbour Crew", memberIds: [BEN, CHIARA] });
  await settle([asha, ben, chiara]);
  return { server, asha, ben, chiara, id: group.id, all: [asha, ben, chiara] };
}

const roles = (device: TestDevice, id: string) => device.store.conversation(id)?.memberRoles;
const events = async (device: TestDevice, id: string): Promise<GroupEvent[]> =>
  (await thread(device, id)).filter((m) => m.kind === "group_event").map((m) => m.groupEvent!);
const lines = (message: StoredMessage, selfId: string) => groupNoticeLines(message, { selfId, nameOf: (id) => NAMES[id] ?? "Someone" });

/** Send a group state this member's own client would never send (a modified client). */
async function forge(device: TestDevice, id: string, patch: Partial<GroupStatePayload>): Promise<void> {
  const conversation = device.store.conversation(id)!;
  const payload: GroupStatePayload = {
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
  await device.store.commit({ outbox: [{ id: payload.id, conversationId: id, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }] });
  device.messenger.pump();
}

afterEach(() => {
  stopAll();
});

describe("GR-1 wire: description and admin events in the group state", () => {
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

  it("round-trips a description and its events, and holds the 512-character limit", () => {
    const state: GroupStatePayload = { ...base, description: "Boats, tides and who brings lunch.", event: { type: "description_changed" } };
    expect(decodePayload(encodePayload(state))).toEqual(state);
    const cleared: GroupStatePayload = { ...base, description: "", event: { type: "description_removed" } };
    expect(decodePayload(encodePayload(cleared))).toEqual(cleared);
    const longest: GroupStatePayload = { ...base, description: "d".repeat(MAX_GROUP_DESCRIPTION_LENGTH) };
    expect(decodePayload(encodePayload(longest))).toEqual(longest);
    expect(() => decodePayload(encodePayload({ ...base, description: "d".repeat(MAX_GROUP_DESCRIPTION_LENGTH + 1) }))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, description: 7 } as never))).toThrow(WireError);
  });

  it("round-trips who became and stopped being an admin, and refuses an event that names nobody", () => {
    const state: GroupStatePayload = { ...base, event: { type: "admins_changed", promoted: [BEN], demoted: [ASHA] } };
    expect(decodePayload(encodePayload(state))).toEqual(state);
    expect(() => decodePayload(encodePayload({ ...base, event: { type: "admins_changed", promoted: [], demoted: [] } }))).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...base, event: { type: "admins_changed", promoted: [7], demoted: [] } } as never))).toThrow(WireError);
  });

  it("reads a state without a description (an older client's) and one with an event it does not know", () => {
    expect(decodePayload(encodePayload(base))).toEqual(base);
    const newer = { ...base, event: { type: "something_later", detail: 1 } } as unknown as GroupStatePayload;
    expect(decodePayload(encodePayload(newer))).toEqual(base);
  });

  it("leaves the description alone when a state does not carry one", () => {
    const current = { groupDescription: "Tides" } as ConversationRecord;
    expect(receivedStateExtras(current, base, false)).toEqual({});
    expect(receivedStateExtras(current, { ...base, description: "Tides" }, false)).toEqual({});
    expect(receivedStateExtras(current, { ...base, description: "Tides and lunch" }, false)).toEqual({
      groupDescription: "Tides and lunch",
      groupDescriptionUnseen: true,
    });
    expect(receivedStateExtras(current, { ...base, description: "" }, false)).toEqual({ groupDescription: "", groupDescriptionUnseen: false });
    expect(receivedStateExtras(current, { ...base, description: "Mine" }, true)).toEqual({ groupDescription: "Mine", groupDescriptionUnseen: false });
  });
});

describe("GR-1 group description", () => {
  it("is written by an admin, reaches every member encrypted, and is new to them until they open the chat", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    await setGroupDescription(asha.messenger.groups, id, "  Boats, tides and who brings lunch.  ");
    await settle(all);

    for (const device of all) expect(device.store.conversation(id)?.groupDescription).toBe("Boats, tides and who brings lunch.");
    expect(asha.store.conversation(id)?.groupDescriptionUnseen).toBe(false);
    expect(ben.store.conversation(id)?.groupDescriptionUnseen).toBe(true);
    expect(JSON.stringify([...server.conversations.values()])).not.toContain("tides");

    // The notice is stored as data, and worded for whoever reads it.
    const notice = (await thread(ben, id)).at(-1)!;
    expect(notice.groupEvent).toEqual({ type: "description_changed" });
    expect(notice.body).toBeUndefined();
    expect(lines(notice, BEN)).toEqual(["Asha changed the group description"]);
    expect(lines((await thread(asha, id)).at(-1)!, ASHA)).toEqual(["You changed the group description"]);
    expect(ben.store.conversation(id)?.last?.preview).toBe("Asha changed the group description");

    // Opening the chat marks it seen; it comes back only when the description changes.
    await markGroupDescriptionSeen(ben.messenger.groups, id);
    expect(ben.store.conversation(id)?.groupDescriptionUnseen).toBe(false);
    await asha.messenger.updateGroupInfo(id, { name: "Harbour Core" });
    await settle(all);
    expect(ben.store.conversation(id)?.groupDescriptionUnseen).toBe(false);
    expect(chiara.store.conversation(id)?.groupDescription).toBe("Boats, tides and who brings lunch.");

    await setGroupDescription(asha.messenger.groups, id, "");
    await settle(all);
    expect(ben.store.conversation(id)?.groupDescription).toBe("");
    expect(ben.store.conversation(id)?.groupDescriptionUnseen).toBe(false);
    expect((await events(ben, id)).at(-1)).toEqual({ type: "description_removed" });
  });

  it("holds 512 characters and sends nothing for the same text", async () => {
    const { server, asha, id, all } = await threeInAGroup();
    await expect(setGroupDescription(asha.messenger.groups, id, "d".repeat(513))).rejects.toThrow(/512/);
    await setGroupDescription(asha.messenger.groups, id, "d".repeat(512));
    await settle(all);
    const sends = server.sends.length;
    await setGroupDescription(asha.messenger.groups, id, "d".repeat(512));
    await settle(all);
    expect(server.sends.length).toBe(sends);
  });

  it("is an admin's to change: a member's own client refuses, and everyone ignores a modified client's", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    await setGroupDescription(asha.messenger.groups, id, "Tides");
    await settle(all);
    await expect(setGroupDescription(ben.messenger.groups, id, "Hijacked")).rejects.toThrow(/admin/i);

    const before = (await thread(chiara, id)).length;
    await forge(ben, id, { description: "Hijacked", event: { type: "description_changed" } });
    await settle(all);
    expect(asha.store.conversation(id)?.groupDescription).toBe("Tides");
    expect(chiara.store.conversation(id)?.groupDescription).toBe("Tides");
    expect((await thread(chiara, id)).length).toBe(before);
  });

  it("reaches a member added later", async () => {
    const { server, asha, id, all } = await threeInAGroup();
    const dave = await addDevice(server, DAVE);
    await setGroupDescription(asha.messenger.groups, id, "Tides");
    await asha.messenger.addGroupMembers(id, [DAVE]);
    await settle([...all, dave]);
    expect(dave.store.conversation(id)?.groupDescription).toBe("Tides");
    expect(dave.store.conversation(id)?.groupDescriptionUnseen).toBe(true);
  });
});

describe("GR-1 more than one admin", () => {
  it("lets an admin make a member an admin: every device takes the role from the server and the new admin can administer", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    await changeGroupAdmins(asha.messenger.groups, id, { promote: [BEN] });
    await settle(all);

    expect(server.conversations.get(id)?.roles).toEqual({ [ASHA]: "admin", [BEN]: "admin", [CHIARA]: "member" });
    for (const device of all) expect(roles(device, id)).toEqual({ [ASHA]: "admin", [BEN]: "admin", [CHIARA]: "member" });
    expect(ben.messenger.isGroupAdmin(ben.store.conversation(id)!)).toBe(true);

    const expected: GroupEvent = { type: "admins_changed", promoted: [BEN], demoted: [] };
    for (const device of all) expect((await events(device, id)).at(-1)).toEqual(expected);
    expect(lines((await thread(asha, id)).at(-1)!, ASHA)).toEqual(["You made Ben an admin"]);
    expect(lines((await thread(ben, id)).at(-1)!, BEN)).toEqual(["Asha made you an admin"]);
    expect(lines((await thread(chiara, id)).at(-1)!, CHIARA)).toEqual(["Asha made Ben an admin"]);

    // Ben's changes are an admin's now, to everyone.
    await ben.messenger.updateGroupInfo(id, { name: "Ben's Crew" });
    await settle(all);
    expect(chiara.store.conversation(id)?.groupName).toBe("Ben's Crew");
    expect(asha.store.conversation(id)?.groupName).toBe("Ben's Crew");

    // And the role can be taken away again.
    await changeGroupAdmins(ben.messenger.groups, id, { demote: [ASHA] });
    await settle(all);
    for (const device of all) expect(roles(device, id)).toEqual({ [ASHA]: "member", [BEN]: "admin", [CHIARA]: "member" });
    expect(lines((await thread(asha, id)).at(-1)!, ASHA)).toEqual(["Ben removed you as an admin"]);
    expect(lines((await thread(chiara, id)).at(-1)!, CHIARA)).toEqual(["Ben removed Asha as an admin"]);
  });

  it("refuses a member who is not an admin, on the server", async () => {
    const { server, ben, id } = await threeInAGroup();
    await expect(changeGroupAdmins(ben.messenger.groups, id, { promote: [BEN] })).rejects.toMatchObject({ status: 403 });
    expect(server.conversations.get(id)?.roles?.[BEN]).toBe("member");
  });

  it("never takes a role from a message: a modified client's claim changes nothing and shows nothing", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    const before = (await thread(asha, id)).length;
    await forge(chiara, id, { event: { type: "admins_changed", promoted: [CHIARA], demoted: [ASHA] } });
    await settle(all);
    expect(server.conversations.get(id)?.roles).toEqual({ [ASHA]: "admin", [BEN]: "member", [CHIARA]: "member" });
    expect(roles(asha, id)).toEqual({ [ASHA]: "admin", [BEN]: "member", [CHIARA]: "member" });
    expect(roles(ben, id)).toEqual({ [ASHA]: "admin", [BEN]: "member", [CHIARA]: "member" });
    expect((await thread(asha, id)).length).toBe(before);
    expect((await events(ben, id)).some((event) => event.type === "admins_changed")).toBe(false);
    // Chiara's rename is still not an admin's.
    await forge(chiara, id, { name: "Chiara's", event: { type: "renamed", name: "Chiara's" } });
    await settle(all);
    expect(asha.store.conversation(id)?.groupName).toBe("Harbour Crew");
  });

  it("words a notice only as far as the server's roles bear it out", async () => {
    const { asha, ben, chiara, id, all } = await threeInAGroup();
    // Asha, an admin, claims more than she did: Ben was never made an admin.
    await changeGroupAdmins(asha.messenger.groups, id, { promote: [CHIARA] });
    await settle(all);
    await forge(asha, id, { event: { type: "admins_changed", promoted: [BEN, CHIARA], demoted: [] } });
    await settle(all);
    expect((await events(ben, id)).at(-1)).toEqual({ type: "admins_changed", promoted: [CHIARA], demoted: [] });
    expect(roles(chiara, id)?.[BEN]).toBe("member");
  });

  it("does not let the last admin step down or leave without naming another", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    expect(mustNameSuccessor(asha.store.conversation(id)!, ASHA)).toBe(true);
    expect(mustNameSuccessor(ben.store.conversation(id)!, BEN)).toBe(false);

    await expect(changeGroupAdmins(asha.messenger.groups, id, { demote: [ASHA] })).rejects.toMatchObject({ code: "last_admin" });
    await expect(leaveGroup(asha.messenger.groups, id)).rejects.toThrow(/admin/i);
    expect(server.conversations.get(id)?.members).toContain(ASHA);

    // Stepping down, naming Ben.
    await changeGroupAdmins(asha.messenger.groups, id, { promote: [BEN], demote: [ASHA] });
    await settle(all);
    for (const device of all) expect(roles(device, id)).toEqual({ [ASHA]: "member", [BEN]: "admin", [CHIARA]: "member" });
    expect(lines((await thread(chiara, id)).at(-1)!, CHIARA)).toEqual(["Asha made Ben an admin", "Asha is no longer an admin"]);
    expect(lines((await thread(asha, id)).at(-1)!, ASHA)).toEqual(["You made Ben an admin", "You are no longer an admin"]);
    expect(mustNameSuccessor(ben.store.conversation(id)!, BEN)).toBe(true);

    // Leaving, naming Chiara: the group hears both before Ben is gone.
    await leaveGroup(ben.messenger.groups, id, { successor: CHIARA });
    await settle(all);
    expect(server.conversations.get(id)?.members).toEqual([ASHA, CHIARA]);
    expect(server.conversations.get(id)?.roles).toEqual({ [ASHA]: "member", [CHIARA]: "admin" });
    expect(ben.store.conversation(id)?.left).toBe(true);
    expect(roles(asha, id)).toEqual({ [ASHA]: "member", [CHIARA]: "admin" });
    // Both arrive, in the order Ben said them.
    const heard = (await thread(asha, id)).filter((m) => m.kind === "group_event").slice(-2);
    expect(heard.map((m) => m.groupEvent)).toEqual([{ type: "admins_changed", promoted: [CHIARA], demoted: [BEN] }, { type: "member_left" }]);
    expect(lines(heard[1]!, ASHA)).toEqual(["Ben left the group"]);
    const farewell = (await thread(ben, id)).filter((m) => m.groupEvent?.type === "member_left");
    expect(farewell.map((m) => lines(m, BEN))).toEqual([["You left the group"]]);
    expect(chiara.messenger.isGroupAdmin(chiara.store.conversation(id)!)).toBe(true);
  });

  it("lets a plain member, and one of two admins, leave without naming anyone", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    await leaveGroup(chiara.messenger.groups, id);
    await settle(all);
    expect(server.conversations.get(id)?.members).toEqual([ASHA, BEN]);
    expect((await events(asha, id)).at(-1)).toEqual({ type: "member_left" });

    await changeGroupAdmins(asha.messenger.groups, id, { promote: [BEN] });
    await settle(all);
    await leaveGroup(asha.messenger.groups, id);
    await settle(all);
    expect(server.conversations.get(id)?.roles).toEqual({ [BEN]: "admin" });
    expect(ben.store.conversation(id)?.memberIds).toEqual([BEN]);
  });
});

describe("GR-1 a member who leaves says so before they are off the server's list", () => {
  it("looks at the server's list again, so the member count follows even when the first look was too early", async () => {
    const { server, asha, ben, chiara, id, all } = await threeInAGroup();
    // Chiara's "left" reaches the others while the server still has her (her leave call is a moment behind).
    await forge(chiara, id, { event: { type: "member_left" } });
    await settle(all);
    expect((await events(ben, id)).at(-1)).toEqual({ type: "member_left" });
    expect(ben.store.conversation(id)?.memberIds).toEqual([ASHA, BEN, CHIARA]);

    server.updateMembers(CHIARA, id, { remove: [CHIARA] });
    await new Promise((done) => setTimeout(done, LEFT_RECHECK_MS[0]! + 300));
    await settle([asha, ben]);
    for (const device of [asha, ben]) expect(device.store.conversation(id)?.memberIds).toEqual([ASHA, BEN]);
  });
});

describe("GR-1 notices are data, worded when drawn", () => {
  const notice = (groupEvent: GroupEvent, senderUserId = ASHA, extra: Partial<StoredMessage> = {}): StoredMessage => ({
    id: "1".repeat(32),
    conversationId: "cnv_" + "1".repeat(32),
    sortAt: "2026-12-23T00:00:00.000Z",
    sentAt: "2026-12-23T00:00:00.000Z",
    kind: "group_event",
    senderUserId,
    mine: false,
    groupEvent,
    ...extra,
  });

  it("words every event for the member reading it", () => {
    expect(lines(notice({ type: "created" }, ASHA, { groupEventName: "Crew" }), BEN)).toEqual(["Asha created the group “Crew”"]);
    expect(lines(notice({ type: "created" }, ASHA, { groupEventName: "Crew", mine: true }), ASHA)).toEqual(["You created the group “Crew”"]);
    expect(lines(notice({ type: "renamed", name: "Core" }), BEN)).toEqual(["Asha changed the group name to “Core”"]);
    expect(lines(notice({ type: "photo_changed" }), BEN)).toEqual(["Asha changed the group photo"]);
    expect(lines(notice({ type: "photo_removed" }), ASHA)).toEqual(["You removed the group photo"]);
    expect(lines(notice({ type: "members_added", userIds: [BEN, CHIARA, DAVE] }), BEN)).toEqual(["Asha added you, Chiara, and Dave"]);
    expect(lines(notice({ type: "members_removed", userIds: [CHIARA] }), ASHA)).toEqual(["You removed Chiara"]);
    expect(lines(notice({ type: "member_left" }, BEN), ASHA)).toEqual(["Ben left the group"]);
    expect(lines(notice({ type: "admins_changed", promoted: [BEN, CHIARA], demoted: [] }), DAVE)).toEqual(["Asha made Ben and Chiara admins"]);
    expect(lines(notice({ type: "admins_changed", promoted: [], demoted: [ASHA] }), BEN)).toEqual(["Asha is no longer an admin"]);
  });

  it("still draws a notice stored before GR-1 from its sentence", () => {
    const old = { ...notice({ type: "member_left" }), body: "Asha added Ben" } as StoredMessage;
    delete old.groupEvent;
    expect(lines(old, BEN)).toEqual(["Asha added Ben"]);
  });
});
