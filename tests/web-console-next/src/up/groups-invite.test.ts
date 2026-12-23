// up-groups GR-3: join a group by link or QR code. The link's format, and
// what the group's devices do when someone joins with it: real Messengers
// over the in-process fake server (chat-harness).
import {
  QR_MAX_BYTES,
  clearGroupInvite,
  groupInviteFromLocation,
  groupInviteLink,
  joinGroupByLink,
  parseGroupInviteFragment,
  readGroupInvite,
  stashGroupInvite,
} from "@web-console-next/lib/up/groups/invite";
import { groupNoticeLines } from "@web-console-next/lib/up/groups/notices";
import { setGroupSettings } from "@web-console-next/lib/up/groups/settings";
import { setGroupDescription } from "@web-console-next/lib/up/groups/state";
import type { StoredMessage } from "@web-console-next/lib/up/message-store";
import { encodeQr } from "@web-console-next/lib/up/qr";
import { decodePayload, encodePayload, newMessageId, type GroupStatePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";
const NAMES: Record<string, string> = { [ASHA]: "Asha", [BEN]: "Ben", [CHIARA]: "Chiara", [DAVE]: "Dave" };
const ORIGIN = "https://up-web-console-next-prod.cookpool.workers.dev";
const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const CNV = `cnv_${"7".repeat(32)}`;

async function groupOfTwo() {
  const server = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
  // The server's clock never stamps two envelopes alike, so a thread's order is the order things were sent in.
  server.now = () => new Date(tick());
  const asha = await addDevice(server, ASHA);
  const ben = await addDevice(server, BEN);
  const chiara = await addDevice(server, CHIARA);
  await settle([asha, ben, chiara]);
  const group = await asha.messenger.createGroup({ name: "Harbour Crew", memberIds: [BEN] });
  await settle([asha, ben, chiara]);
  return { server, asha, ben, chiara, id: group.id, all: [asha, ben, chiara] };
}

const notices = async (device: TestDevice, id: string) => (await thread(device, id)).filter((m) => m.kind === "group_event");
const lines = (message: StoredMessage, selfId: string) => groupNoticeLines(message, { selfId, nameOf: (id) => NAMES[id] ?? "Someone" });

afterEach(() => {
  stopAll();
});

describe("GR-3 the invite link", () => {
  it("carries the group, the token and the name in the fragment, and reads them back", () => {
    const link = groupInviteLink(ORIGIN, "harbour-street", { conversationId: CNV, token: TOKEN, name: "Harbour Crew & Friends" });
    const url = new URL(link);
    expect(url.pathname).toBe("/w/harbour-street");
    expect(url.search).toBe("");
    // Nothing a server would see names the group or holds the token.
    expect(url.origin + url.pathname + url.search).not.toMatch(/Harbour|AbCd|7777/);
    expect(parseGroupInviteFragment(url.hash)).toEqual({ conversationId: CNV, token: TOKEN, name: "Harbour Crew & Friends" });
    expect(groupInviteFromLocation(url)).toEqual({ orgSlug: "harbour-street", conversationId: CNV, token: TOKEN, name: "Harbour Crew & Friends" });
  });

  it("refuses a fragment that is not an invite, and an invite anywhere but a workspace's own address", () => {
    for (const hash of ["", "#", "#g=zz&t=" + TOKEN, `#g=${"7".repeat(32)}&t=short`, `#g=${"7".repeat(32)}`, `#org=org_x&token=y`]) {
      expect(parseGroupInviteFragment(hash)).toBeNull();
    }
    const fragment = new URL(groupInviteLink(ORIGIN, "harbour-street", { conversationId: CNV, token: TOKEN, name: "Crew" })).hash;
    expect(groupInviteFromLocation({ pathname: "/w/harbour-street/settings", hash: fragment })).toBeNull();
    expect(groupInviteFromLocation({ pathname: "/login", hash: fragment })).toBeNull();
    expect(parseGroupInviteFragment(fragment)?.name).toBe("Crew");
  });

  it("fits a QR code whatever the name: the name is cut, the group and token never", () => {
    const long = "Καλημέρα ".repeat(9).trim().slice(0, 80);
    const invite = { conversationId: CNV, token: TOKEN, name: long };
    expect(new TextEncoder().encode(groupInviteLink(ORIGIN, "harbour-street", invite)).length).toBeGreaterThan(QR_MAX_BYTES);
    const forQr = groupInviteLink(ORIGIN, "harbour-street", invite, QR_MAX_BYTES);
    expect(new TextEncoder().encode(forQr).length).toBeLessThanOrEqual(QR_MAX_BYTES);
    const parsed = parseGroupInviteFragment(new URL(forQr).hash)!;
    expect(parsed).toMatchObject({ conversationId: CNV, token: TOKEN });
    expect(parsed.name.endsWith("…")).toBe(true);
    expect(long.startsWith(parsed.name.slice(0, -1).trimEnd())).toBe(true);
    expect(() => encodeQr(new TextEncoder().encode(forQr))).not.toThrow();
    // A short name is not touched.
    const short = { conversationId: CNV, token: TOKEN, name: "Harbour Crew" };
    expect(groupInviteLink(ORIGIN, "harbour-street", short, QR_MAX_BYTES)).toBe(groupInviteLink(ORIGIN, "harbour-street", short));
  });

  it("waits in the tab's storage while its reader signs in, and is cleared when used", () => {
    const held = new Map<string, string>();
    const storage = {
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    };
    expect(readGroupInvite(storage)).toBeNull();
    const pending = { orgSlug: "harbour-street", conversationId: CNV, token: TOKEN, name: "Harbour Crew" };
    stashGroupInvite(pending, storage);
    expect(readGroupInvite(storage)).toEqual(pending);
    held.set([...held.keys()][0]!, JSON.stringify({ ...pending, token: "not a token" }));
    expect(readGroupInvite(storage)).toBeNull();
    stashGroupInvite(pending, storage);
    clearGroupInvite(storage);
    expect(readGroupInvite(storage)).toBeNull();
  });

  it("round-trips the joined_by_link event", () => {
    const state: GroupStatePayload = {
      v: 1,
      kind: "group-state",
      id: newMessageId(),
      conversationId: CNV,
      sentAt: "2026-12-23T00:00:00.000Z",
      revision: 1,
      name: "Harbour Crew",
      photo: null,
      event: { type: "joined_by_link" },
    };
    expect(decodePayload(encodePayload(state))).toEqual(state);
  });
});

describe("GR-3 joining with the link", () => {
  it("adds a member of the workspace, tells the group, and an admin's device answers with the group's real state", async () => {
    const { server, asha, ben, chiara, id, all } = await groupOfTwo();
    await setGroupDescription(asha.messenger.groups, id, "Boats and tides");
    await setGroupSettings(asha.messenger.groups, id, { edit: "everyone" });
    await settle(all);
    const invite = await asha.messenger.groups.invites!.reset(id);
    expect((await asha.messenger.groups.invites!.get(id))?.token).toBe(invite.token);

    // Chiara opens a link whose name is out of date.
    const joined = await joinGroupByLink(chiara.messenger.groups, { conversationId: id, token: invite.token, name: "An old name" });
    expect(joined.groupName).toBe("An old name");
    await settle(all);

    expect(server.conversations.get(id)?.members).toEqual([ASHA, BEN, CHIARA]);
    expect(server.conversations.get(id)?.roles?.[CHIARA]).toBe("member");
    // Everyone learns it, as data.
    for (const device of [asha, ben]) {
      const notice = (await notices(device, id)).at(-1)!;
      expect(notice.groupEvent).toEqual({ type: "joined_by_link" });
      expect(lines(notice, device.userId)).toEqual(["Chiara joined with the invite link"]);
      expect(device.store.conversation(id)?.memberIds).toEqual([ASHA, BEN, CHIARA]);
    }
    expect(lines((await notices(chiara, id)).find((m) => m.groupEvent?.type === "joined_by_link")!, CHIARA)).toEqual(["You joined with the invite link"]);

    // The newcomer's state (the link's name) was taken by nobody, though everyone may edit here.
    expect(asha.store.conversation(id)?.groupName).toBe("Harbour Crew");
    expect(ben.store.conversation(id)?.groupDescription).toBe("Boats and tides");
    // And the admin's answer gave her the real one.
    expect(chiara.store.conversation(id)).toMatchObject({
      groupName: "Harbour Crew",
      groupDescription: "Boats and tides",
      groupSettings: { send: "everyone", edit: "everyone" },
    });

    // She is in the conversation for real: messages flow both ways.
    await chiara.messenger.sendText(id, "Hello, I used the link");
    await asha.messenger.sendText(id, "Welcome");
    await settle(all);
    expect((await thread(ben, id)).some((m) => m.body === "Hello, I used the link")).toBe(true);
    expect((await thread(chiara, id)).some((m) => m.body === "Welcome")).toBe(true);
    // The server never saw the name, in the link or anywhere.
    expect(JSON.stringify([...server.conversations.values(), ...server.invites.values()])).not.toMatch(/Harbour|old name/);
  });

  it("refuses a link that was reset or turned off, and a wrong token", async () => {
    const { asha, chiara, id, all } = await groupOfTwo();
    const first = await asha.messenger.groups.invites!.reset(id);
    const second = await asha.messenger.groups.invites!.reset(id);
    await expect(joinGroupByLink(chiara.messenger.groups, { conversationId: id, token: first.token, name: "Crew" })).rejects.toMatchObject({ status: 404 });
    await asha.messenger.groups.invites!.remove(id);
    expect(await asha.messenger.groups.invites!.get(id)).toBeNull();
    await expect(joinGroupByLink(chiara.messenger.groups, { conversationId: id, token: second.token, name: "Crew" })).rejects.toMatchObject({ status: 404 });
    await settle(all);
    expect(chiara.store.conversation(id)).toBeNull();
  });

  it("is an admin's to make and read", async () => {
    const { asha, ben, id } = await groupOfTwo();
    await asha.messenger.groups.invites!.reset(id);
    await expect(ben.messenger.groups.invites!.get(id)).rejects.toMatchObject({ status: 403 });
    await expect(ben.messenger.groups.invites!.reset(id)).rejects.toMatchObject({ status: 403 });
  });

  it("does nothing new for someone who is in the group already", async () => {
    const { server, asha, ben, id, all } = await groupOfTwo();
    const invite = await asha.messenger.groups.invites!.reset(id);
    const sends = server.sends.length;
    const before = (await notices(asha, id)).length;
    await joinGroupByLink(ben.messenger.groups, { conversationId: id, token: invite.token, name: "Crew" });
    await settle(all);
    expect(server.sends.length).toBe(sends);
    expect((await notices(asha, id)).length).toBe(before);
    expect(ben.store.conversation(id)?.groupName).toBe("Harbour Crew");
  });

  it("never takes the state that comes with \"joined\": a modified client cannot rename or close the group with it", async () => {
    const { asha, ben, chiara, id, all } = await groupOfTwo();
    await setGroupSettings(asha.messenger.groups, id, { edit: "everyone" });
    await settle(all);
    const before = (await notices(asha, id)).length;
    const payload: GroupStatePayload = {
      v: 1,
      kind: "group-state",
      id: newMessageId(),
      conversationId: id,
      sentAt: new Date().toISOString(),
      revision: 99,
      name: "Taken over",
      photo: null,
      settings: { send: "admins", edit: "admins" },
      event: { type: "joined_by_link" },
    };
    await ben.store.commit({ outbox: [{ id: payload.id, conversationId: id, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }] });
    ben.messenger.pump();
    await settle(all);
    expect(asha.store.conversation(id)?.groupName).toBe("Harbour Crew");
    expect(asha.store.conversation(id)?.groupSettings).toEqual({ send: "everyone", edit: "everyone" });
    // Ben is a member, so "Ben joined with the invite link" is drawn: true of the list, and harmless.
    expect((await notices(asha, id)).length).toBe(before + 1);
    void chiara;
  });
});
