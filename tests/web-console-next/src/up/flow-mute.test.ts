// up-flow FL-2: a mute lasts 8 hours, a week or until it is unmuted, ends on
// its own, reaches the server (which then leaves out the push) and the
// member's other devices.
import { chatMuted } from "@web-console-next/lib/up/flow/chat-actions";
import { applyChatChange, decodeChatSyncChange, normalizeMuteUntil, type ChatSyncPayload } from "@web-console-next/lib/up/flow/chat-sync";
import { MUTE_CHOICES, effectiveMute, muteDescription, muteUntil, mutesToApply } from "@web-console-next/lib/up/flow/mute";
import { FLOW_STRINGS } from "@web-console-next/lib/up/flow/strings";
import type { ConversationRecord } from "@web-console-next/lib/up/message-store";
import { conversationFromServer } from "@web-console-next/lib/up/messenger";
import { decodePayload, encodePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, type TestDevice } from "./chat-harness";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-23T12:00:00.000Z");

function record(over: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "cnv_0123456789abcdef0123456789abcdef",
    kind: "direct",
    peerUserId: BEN,
    memberIds: [ASHA, BEN],
    devices: null,
    last: null,
    lastActivityAt: "2026-12-23T10:00:00.000Z",
    unread: 0,
    createdAt: "2026-12-23T09:00:00.000Z",
    ...over,
  };
}

afterEach(() => {
  stopAll();
});

describe("FL-2 how long a mute lasts", () => {
  it("offers 8 hours, 1 week and Always", () => {
    expect(MUTE_CHOICES.map((choice) => choice.label)).toEqual(["8 hours", "1 week", "Always"]);
    expect(muteUntil("8h", NOW)).toBe("2026-12-23T20:00:00.000Z");
    expect(muteUntil("1w", NOW)).toBe("2026-12-30T12:00:00.000Z");
    expect(muteUntil("always", NOW)).toBe("forever");
  });

  it("ends on its own: past its time the chat is not muted, with nothing having to run", () => {
    const chat = record({ mutedUntil: muteUntil("8h", NOW) });
    expect(chatMuted(chat, NOW + 7 * HOUR)).toBe(true);
    expect(chatMuted(chat, NOW + 8 * HOUR + 1)).toBe(false);
    expect(effectiveMute(chat, NOW + 7 * HOUR)).toBe("2026-12-23T20:00:00.000Z");
    expect(effectiveMute(chat, NOW + 9 * HOUR)).toBeNull();
    expect(effectiveMute(record({ mutedUntil: "forever" }), NOW + 1000 * 24 * HOUR)).toBe("forever");
  });

  it("says when it ends, in whole sentences", () => {
    const now = new Date(NOW);
    expect(muteDescription(record(), now, "en-GB")).toBeNull();
    expect(muteDescription(record({ mutedUntil: "forever" }), now, "en-GB")).toBe(FLOW_STRINGS.mutedAlways);
    const today = new Date(now);
    today.setHours(today.getHours() + 2);
    expect(muteDescription(record({ mutedUntil: today.toISOString() }), now, "en-GB")).toMatch(/^Muted until \d{1,2}:\d{2}$/);
    expect(muteDescription(record({ mutedUntil: muteUntil("1w", NOW) }), now, "en-GB")).toMatch(/^Muted until \w{3},? \d{1,2} Dec, \d{1,2}:\d{2}$/);
    expect(muteDescription(record({ mutedUntil: "2026-12-23T11:00:00.000Z" }), now, "en-GB")).toBeNull();
  });

  it("normalises an end time and refuses what is not one", () => {
    expect(normalizeMuteUntil(null)).toBeNull();
    expect(normalizeMuteUntil("forever")).toBe("forever");
    expect(normalizeMuteUntil("2026-12-23T20:00:00+05:30")).toBe("2026-12-23T14:30:00.000Z");
    expect(normalizeMuteUntil("later")).toBeUndefined();
    expect(normalizeMuteUntil(5)).toBeUndefined();
  });
});

describe("FL-2 the muted change between a member's devices", () => {
  const base = { v: 1 as const, kind: "chat-sync" as const, id: "0123456789abcdef0123456789abcdef", conversationId: record().id, sentAt: "2026-12-23T00:00:00.000Z" };

  it("round-trips, for a time, forever and unmuted", () => {
    for (const until of ["2026-12-23T20:00:00.000Z", "forever", null]) {
      const payload: ChatSyncPayload = { ...base, change: { type: "muted", until } };
      expect(decodePayload(encodePayload(payload))).toEqual(payload);
    }
    expect(decodeChatSyncChange({ type: "muted", until: "soon" })).toBeNull();
    expect(decodeChatSyncChange({ type: "muted" })).toBeNull();
  });

  it("the device that hears of a mute owes it to the server too; the same mute again changes nothing", () => {
    const muted = applyChatChange(record(), { type: "muted", until: "forever" }, "t");
    expect(muted).toMatchObject({ mutedUntil: "forever", muteSynced: false });
    expect(applyChatChange(muted, { type: "muted", until: "forever" }, "t")).toBe(muted);
    expect(applyChatChange(record(), { type: "muted", until: null }, "t").muteSynced).toBeUndefined();
  });

  it("a conversation merged again from the server keeps what is still owed", () => {
    const kept = record({ mutedUntil: "forever", muteSynced: false });
    const merged = conversationFromServer(
      { id: kept.id, kind: "direct", createdBy: ASHA, createdAt: kept.createdAt, members: [ASHA, BEN].map((userId) => ({ userId, role: "member" as const, joinedAt: kept.createdAt })) },
      ASHA,
      kept,
    );
    expect(merged).toMatchObject({ mutedUntil: "forever", muteSynced: false });
  });
});

describe("FL-2 taking the server's list", () => {
  const A = "cnv_000000000000000000000000000000a1";
  const B = "cnv_000000000000000000000000000000b2";
  const C = "cnv_000000000000000000000000000000c3";

  it("takes a mute set elsewhere, drops one unmuted elsewhere, and leaves what this device has not told the server yet", () => {
    const conversations = [
      record({ id: A }),
      record({ id: B, mutedUntil: "forever", muteSynced: true }),
      record({ id: C, mutedUntil: "forever", muteSynced: false }),
    ];
    expect(mutesToApply(conversations, [{ conversationId: A, until: "2026-12-24T00:00:00.000Z" }], NOW)).toEqual([
      { conversationId: A, until: "2026-12-24T00:00:00.000Z" },
      { conversationId: B, until: null },
    ]);
  });

  it("changes nothing when both agree, however the time is written, or when a local mute has simply run out", () => {
    const conversations = [
      record({ id: A, mutedUntil: "2026-12-24T00:00:00.000Z" }),
      record({ id: B, mutedUntil: "forever" }),
      record({ id: C, mutedUntil: "2026-12-23T11:00:00.000Z" }),
    ];
    const server = [
      { conversationId: A, until: "2026-12-24T00:00:00Z" },
      { conversationId: B, until: "forever" },
    ];
    expect(mutesToApply(conversations, server, NOW)).toEqual([]);
  });
});

describe("FL-2 end to end: the server and the member's other devices", () => {
  async function setUp() {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const phone = await addDevice(server, ASHA);
    const laptop = await addDevice(server, ASHA, { sameIdentityAs: phone });
    const ben = await addDevice(server, BEN);
    const all = [phone, laptop, ben];
    const conversation = await phone.messenger.openDirect(BEN);
    await phone.messenger.sendText(conversation.id, "Dinner at seven?");
    await settle(all);
    await ben.messenger.sendText(conversation.id, "Yes");
    await settle(all);
    return { server, phone, laptop, ben, all, id: conversation.id };
  }
  const chat = (device: TestDevice, id: string) => device.store.conversation(id)!;
  const now = () => Date.now();

  it("a mute on one device reaches the server and the linked device, and the server then sends Asha no push; unmuting brings it back", async () => {
    const { server, phone, laptop, ben, all, id } = await setUp();
    // The harness's clock is fixed in the past; the server's is the real one. Mute for good, then for a time.
    await phone.messenger.setMutedUntil(id, "forever");
    await settle(all);
    expect(server.mutes.get(`${ASHA}:${id}`)).toBe("forever");
    expect(chat(phone, id)).toMatchObject({ mutedUntil: "forever", muteSynced: true });
    expect(chat(laptop, id)).toMatchObject({ mutedUntil: "forever", muteSynced: true });
    // Ben muted nothing, and nobody told him anything.
    expect(chat(ben, id).mutedUntil ?? null).toBeNull();
    expect(server.isMuted(BEN, id)).toBe(false);

    // Both of Asha's devices go offline: a message from Ben is stored for them and nobody is pushed.
    for (const device of [phone, laptop]) {
      device.socket?.stop();
      server.sockets.delete(device.deviceId);
    }
    await settle(all);
    server.pushes.length = 0;
    await ben.messenger.sendText(id, "Are you there?");
    await settle([ben]);
    expect(server.pushes).toEqual([]);
    expect(server.mailboxes.get(phone.deviceId)!.length).toBeGreaterThan(0);

    // Unmuted on the server (as another device would): the next message pushes to both.
    server.mutes.delete(`${ASHA}:${id}`);
    await ben.messenger.sendText(id, "Hello?");
    await settle([ben]);
    expect(server.pushes.map((push) => push.deviceId).sort()).toEqual([laptop.deviceId, phone.deviceId].sort());
  });

  it("a timed mute is sent as its end time, and an unmute as null", async () => {
    const { server, phone, laptop, all, id } = await setUp();
    const until = new Date(now() + 8 * HOUR).toISOString();
    await phone.messenger.setMutedUntil(id, until);
    await settle(all);
    expect(server.mutes.get(`${ASHA}:${id}`)).toBe(until);
    expect(chat(laptop, id).mutedUntil).toBe(until);
    await laptop.messenger.setMuted(id, false);
    await settle(all);
    expect(server.mutes.has(`${ASHA}:${id}`)).toBe(false);
    expect(chat(phone, id).mutedUntil ?? null).toBeNull();
    expect(chat(phone, id).muteSynced).toBe(true);
    await expect(phone.messenger.setMutedUntil(id, "whenever")).rejects.toThrow();
  });

  it("a mute made while the server cannot be reached is told on the next sync, and is not undone by the server's older list", async () => {
    // Ben has one device, so nobody else can tell the server for him.
    const { server, ben, all, id } = await setUp();
    const put = ben.api.setConversationMute!;
    let down = true;
    ben.api.setConversationMute = async (...args) => {
      if (down) throw Object.assign(new TypeError("Failed to fetch"), { status: 0 });
      return put(...args);
    };
    await ben.messenger.setMutedUntil(id, "forever");
    await settle(all);
    expect(server.mutes.has(`${BEN}:${id}`)).toBe(false);
    expect(chat(ben, id)).toMatchObject({ mutedUntil: "forever", muteSynced: false });
    // A sync while it is still down reads an empty list: the local mute stays.
    await ben.messenger.syncMutes();
    expect(chat(ben, id).mutedUntil).toBe("forever");
    down = false;
    await ben.messenger.syncMutes();
    expect(server.mutes.get(`${BEN}:${id}`)).toBe("forever");
    expect(chat(ben, id).muteSynced).toBe(true);
  });

  it("a device that was not there when the mute was made learns it from the server's list", async () => {
    const { server, phone, all, id } = await setUp();
    await phone.messenger.setMutedUntil(id, "forever");
    await settle(all);
    const tablet = await addDevice(server, ASHA, { sameIdentityAs: phone });
    await tablet.messenger.syncConversations();
    await settle([...all, tablet]);
    expect(chat(tablet, id)).toMatchObject({ mutedUntil: "forever", muteSynced: true });
    // And an unmute made elsewhere, the same way.
    server.mutes.delete(`${ASHA}:${id}`);
    await tablet.messenger.syncMutes();
    expect(chat(tablet, id).mutedUntil ?? null).toBeNull();
  });
});
