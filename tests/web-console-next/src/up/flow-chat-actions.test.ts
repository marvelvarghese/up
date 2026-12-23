// up-flow FL-1: a chat's actions (pin, mute, archive, mark as unread,
// delete), the gestures that reach them on a phone, and the notes that carry
// them to the member's other devices and to nobody else.
import type { ReceivedEnvelope } from "@saas/contracts/messaging";
import { toBase64 } from "@web-console-next/lib/up/base64";
import { CHAT_ACTION_ORDER, chatAction, chatActions, chatMuted, runChatAction } from "@web-console-next/lib/up/flow/chat-actions";
import {
  applyChatChange,
  clearedConversation,
  decodeChatSyncChange,
  isChatHidden,
  isChatUnread,
  mergeOwnDevices,
  ownOtherDevices,
  sortBoundThrough,
  type ChatSyncPayload,
} from "@web-console-next/lib/up/flow/chat-sync";
import {
  COMMIT_MIN_PX,
  LONG_PRESS_MS,
  PRESS_SLOP,
  REVEAL_BUTTON_WIDTH,
  dragAxis,
  dragOffset,
  releaseSwipe,
  revealWidth,
  sideOf,
} from "@web-console-next/lib/up/flow/gestures";
import { FLOW_STRINGS } from "@web-console-next/lib/up/flow/strings";
import type { ConversationRecord } from "@web-console-next/lib/up/message-store";
import { conversationFromServer } from "@web-console-next/lib/up/messenger";
import { meshAwareApi } from "@web-console-next/lib/up/mesh/mesh-api";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { decodePayload, encodePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread, type TestDevice } from "./chat-harness";

function twoPeopleServer(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
  ]);
}

function record(over: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "cnv_0123456789abcdef0123456789abcdef",
    kind: "direct",
    peerUserId: BEN,
    memberIds: [ASHA, BEN],
    devices: null,
    last: { id: "m1", kind: "text", preview: "Hi", mine: false, at: "2026-12-23T10:00:00.000Z" },
    lastActivityAt: "2026-12-23T10:00:00.000Z",
    unread: 0,
    createdAt: "2026-12-23T09:00:00.000Z",
    ...over,
  };
}

afterEach(() => {
  stopAll();
});

describe("FL-1 gestures", () => {
  it("a drag is nothing until it has moved, then a swipe or a scroll", () => {
    expect(LONG_PRESS_MS).toBe(500);
    expect(dragAxis(PRESS_SLOP - 1, 3)).toBeNull();
    expect(dragAxis(30, 4)).toBe("horizontal");
    expect(dragAxis(-30, 4)).toBe("horizontal");
    expect(dragAxis(8, 30)).toBe("vertical");
    // A diagonal drag scrolls: the list must not fight the finger.
    expect(dragAxis(20, 18)).toBe("vertical");
  });

  it("dragging right uncovers the leading side, left the trailing side", () => {
    expect(sideOf(40)).toBe("leading");
    expect(sideOf(-40)).toBe("trailing");
    expect(sideOf(0)).toBeNull();
  });

  it("Apple's style stops just past its buttons and keeps them open when let go past half", () => {
    const buttons = { leading: 2, trailing: 1 };
    expect(dragOffset("ios", 0, 500, 390, buttons)).toBe(revealWidth(2) + 24);
    expect(dragOffset("ios", 0, -500, 390, buttons)).toBe(-(REVEAL_BUTTON_WIDTH + 24));
    expect(releaseSwipe("ios", -20, 390, buttons)).toEqual({ type: "close" });
    expect(releaseSwipe("ios", -60, 390, buttons)).toEqual({ type: "reveal", side: "trailing", offset: -REVEAL_BUTTON_WIDTH });
    expect(releaseSwipe("ios", 100, 390, buttons)).toEqual({ type: "reveal", side: "leading", offset: revealWidth(2) });
    // An open row dragged back shut closes.
    expect(dragOffset("ios", -REVEAL_BUTTON_WIDTH, 70, 390, buttons)).toBe(-6);
    expect(releaseSwipe("ios", -6, 390, buttons)).toEqual({ type: "close" });
  });

  it("Material's style follows the finger and acts only when let go far enough", () => {
    const buttons = { leading: 1, trailing: 1 };
    expect(dragOffset("android", 0, -200, 390, buttons)).toBe(-200);
    expect(dragOffset("android", 0, -900, 390, buttons)).toBe(-390);
    expect(releaseSwipe("android", -(COMMIT_MIN_PX - 1), 200, buttons)).toEqual({ type: "close" });
    expect(releaseSwipe("android", -140, 390, buttons)).toEqual({ type: "commit", side: "trailing" });
    expect(releaseSwipe("android", 140, 390, buttons)).toEqual({ type: "commit", side: "leading" });
    // 35% of a wide row is more than the minimum.
    expect(releaseSwipe("android", 120, 600, buttons)).toEqual({ type: "close" });
  });

  it("a side with no buttons does not move", () => {
    expect(dragOffset("ios", 0, 80, 390, { leading: 0, trailing: 1 })).toBe(0);
    expect(dragOffset("android", 0, 80, 390, { leading: 0, trailing: 1 })).toBe(0);
    expect(releaseSwipe("android", 200, 390, { leading: 0, trailing: 1 })).toEqual({ type: "close" });
  });
});

describe("FL-1 the actions of a chat", () => {
  it("offers pin, mute, archive, mark as unread and delete, in that order, worded for the chat's state", () => {
    expect(CHAT_ACTION_ORDER).toEqual(["pin", "mute", "archive", "unread", "delete"]);
    expect(chatActions(record()).map((action) => action.label)).toEqual([
      FLOW_STRINGS.pin,
      FLOW_STRINGS.mute,
      FLOW_STRINGS.archive,
      FLOW_STRINGS.markUnread,
      FLOW_STRINGS.deleteChat,
    ]);
    const busy = record({ pinnedAt: "2026-12-23T10:00:00.000Z", mutedUntil: "forever", archived: true, unread: 2 });
    expect(chatActions(busy).map((action) => action.label)).toEqual([
      FLOW_STRINGS.unpin,
      FLOW_STRINGS.unmute,
      FLOW_STRINGS.unarchive,
      FLOW_STRINGS.markRead,
      FLOW_STRINGS.deleteChat,
    ]);
    expect(chatAction(busy, "delete").destructive).toBe(true);
    expect(chatAction(record({ markedUnread: true }), "unread").active).toBe(true);
  });

  it("a mute with an end time is over once the time has passed", () => {
    const now = Date.parse("2026-12-23T12:00:00.000Z");
    expect(chatMuted(record({ mutedUntil: "forever" }), now)).toBe(true);
    expect(chatMuted(record({ mutedUntil: "2026-12-23T13:00:00.000Z" }), now)).toBe(true);
    expect(chatMuted(record({ mutedUntil: "2026-12-23T11:00:00.000Z" }), now)).toBe(false);
    expect(chatMuted(record({ mutedUntil: null }), now)).toBe(false);
    expect(chatMuted(record({ mutedUntil: "not a time" }), now)).toBe(false);
  });

  it("runs each action as the opposite of the chat's state", async () => {
    const calls: unknown[][] = [];
    const target = {
      setPinned: async (...args: unknown[]) => void calls.push(["pin", ...args]),
      setMuted: async (...args: unknown[]) => void calls.push(["mute", ...args]),
      setMutedUntil: async (...args: unknown[]) => void calls.push(["mute-until", ...args]),
      setArchived: async (...args: unknown[]) => void calls.push(["archive", ...args]),
      setMarkedUnread: async (...args: unknown[]) => void calls.push(["unread", ...args]),
      deleteChat: async (...args: unknown[]) => void calls.push(["delete", ...args]),
    };
    const chat = record({ pinnedAt: "2026-12-23T10:00:00.000Z", unread: 3 });
    for (const id of CHAT_ACTION_ORDER) await runChatAction(target, chat, id);
    expect(calls).toEqual([
      ["pin", chat.id, false],
      ["mute", chat.id, true],
      ["archive", chat.id, true],
      ["unread", chat.id, false],
      ["delete", chat.id],
    ]);
  });

  it("every sentence is whole: none is built from pieces", () => {
    expect(FLOW_STRINGS.deleteDirectBody("Ben")).toBe(
      "Every message in this chat is removed from this device and your linked devices. Ben keeps their copy.",
    );
    expect(FLOW_STRINGS.deleteGroupBody("Trip")).toContain("“Trip”");
    expect(FLOW_STRINGS.chatOptionsFor("Ben")).toBe("Chat options for Ben");
  });
});

describe("FL-1 the record of a chat", () => {
  it("is unread while it has unread messages or was marked by hand; marking read clears both", () => {
    expect(isChatUnread(record())).toBe(false);
    expect(isChatUnread(record({ unread: 1 }))).toBe(true);
    expect(isChatUnread(record({ markedUnread: true }))).toBe(true);
    const marked = applyChatChange(record(), { type: "unread", value: true }, "t");
    expect(marked.markedUnread).toBe(true);
    const read = applyChatChange(record({ unread: 4, markedUnread: true }), { type: "unread", value: false }, "t");
    expect(read).toMatchObject({ unread: 0, markedUnread: false });
    // Nothing to change: the same record back, so nothing is written or sent.
    const plain = record();
    expect(applyChatChange(plain, { type: "unread", value: false }, "t")).toBe(plain);
    expect(applyChatChange(plain, { type: "pinned", value: false }, "t")).toBe(plain);
  });

  it("archiving unpins; pinning records when", () => {
    const pinned = applyChatChange(record(), { type: "pinned", value: true }, "2026-12-23T11:00:00.000Z");
    expect(pinned.pinnedAt).toBe("2026-12-23T11:00:00.000Z");
    const archived = applyChatChange(pinned, { type: "archived", value: true }, "t");
    expect(archived).toMatchObject({ archived: true, pinnedAt: null });
  });

  it("a deleted chat is empty and hidden until something arrives; the unread filter counts marked chats", () => {
    const deleted = clearedConversation(record({ unread: 3, pinnedAt: "x", archived: true, kind: "group" }), "2026-12-23T12:00:00.000Z");
    expect(deleted).toMatchObject({ last: null, unread: 0, pinnedAt: null, archived: false, deletedAt: "2026-12-23T12:00:00.000Z" });
    expect(isChatHidden(deleted)).toBe(true);
    expect(isChatHidden({ ...deleted, last: record().last })).toBe(false);
    const other = record({ id: "cnv_ffffffffffffffffffffffffffffffff", markedUnread: true });
    const options = { query: "", activeId: null, nameOf: () => "x" };
    // An empty group is listed; a deleted one is not.
    expect(visibleConversations([deleted, other], { ...options, filter: "all" }).map((c) => c.id)).toEqual([other.id]);
    expect(visibleConversations([record(), other], { ...options, filter: "unread" }).map((c) => c.id)).toEqual([other.id]);
  });

  it("a conversation merged again from the server keeps its mark and its deletion", () => {
    const kept = record({ kind: "group", peerUserId: null, markedUnread: true, deletedAt: "2026-12-23T12:00:00.000Z", last: null });
    const merged = conversationFromServer(
      {
        id: kept.id,
        kind: "group",
        createdBy: ASHA,
        createdAt: kept.createdAt,
        members: [
          { userId: ASHA, role: "admin", joinedAt: kept.createdAt },
          { userId: BEN, role: "member", joinedAt: kept.createdAt },
          { userId: "usr_000000000000000000000000000000c2", role: "member", joinedAt: kept.createdAt },
        ],
      },
      ASHA,
      kept,
    );
    expect(merged.memberIds).toHaveLength(3);
    expect(merged).toMatchObject({ markedUnread: true, deletedAt: "2026-12-23T12:00:00.000Z" });
    expect(isChatHidden(merged)).toBe(true);
  });

  it("the delete bound takes in every message at or before the time, and none after", () => {
    const bound = sortBoundThrough("2026-12-23T12:00:00.000Z");
    expect("2026-12-23T12:00:00.000Z|ffffffffffffffffffffffffffffffff" < bound).toBe(true);
    expect("2026-12-23T12:00:00.000Z|env_0123" < bound).toBe(true);
    expect("2026-12-23T12:00:00.001Z|00000000000000000000000000000000" < bound).toBe(false);
  });

  it("own devices are picked out of a list, and replaced in it without touching anyone else's", () => {
    const devices = [
      { userId: ASHA, deviceId: "dev_a1", deviceNumber: 1 },
      { userId: ASHA, deviceId: "dev_a2", deviceNumber: 2 },
      { userId: BEN, deviceId: "dev_b1", deviceNumber: 1 },
    ];
    expect(ownOtherDevices(devices, ASHA, "dev_a1").map((d) => d.deviceId)).toEqual(["dev_a2"]);
    expect(ownOtherDevices(null, ASHA, "dev_a1")).toEqual([]);
    const merged = mergeOwnDevices(devices, ASHA, [{ userId: ASHA, deviceId: "dev_a3", deviceNumber: 3 }]);
    expect(merged.map((d) => d.deviceId).sort()).toEqual(["dev_a3", "dev_b1"]);
    // An answer that named someone else's device would not be taken as the member's own.
    expect(mergeOwnDevices(devices, ASHA, [{ userId: BEN, deviceId: "dev_evil", deviceNumber: 9 }]).map((d) => d.deviceId)).toEqual(["dev_b1"]);
  });
});

describe("FL-1 a note for own devices and the offline mesh", () => {
  it("is not carried by the mesh: with no network it fails as unreachable and waits for the server", async () => {
    const meshSends: unknown[] = [];
    const mesh = {
      running: true,
      pack: () => ({ devices: [{ userId: BEN, deviceId: "dev_b1", deviceNumber: 1 }] }),
      nearbyDevices: () => [],
      send: async (...args: unknown[]) => {
        meshSends.push(args);
        return ["dev_b1"];
      },
    };
    const offline = Object.assign(new TypeError("Failed to fetch"), {});
    const api = meshAwareApi(
      {
        createConversation: async () => {
          throw offline;
        },
        getConversation: async () => {
          throw offline;
        },
        listConversations: async () => {
          throw offline;
        },
        fetchPreKeyBundles: async () => {
          throw offline;
        },
        sendMessage: async () => {
          throw offline;
        },
      },
      { mesh: () => mesh as never, store: () => ({ conversation: () => record() }) as never, userId: ASHA, deviceId: "dev_a1" },
    );
    const body = { senderDeviceId: "dev_a1", envelopes: [], ownDevicesOnly: true };
    await expect(api.sendMessage(record().id, body, "key-1")).rejects.toBe(offline);
    expect(meshSends).toEqual([]);
  });
});

describe("FL-1 the chat-sync wire kind", () => {
  const base = {
    v: 1 as const,
    kind: "chat-sync" as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
  };

  it("round-trips every change", () => {
    const changes: ChatSyncPayload["change"][] = [
      { type: "pinned", value: true },
      { type: "archived", value: false },
      { type: "unread", value: true },
      { type: "deleted", through: "2026-12-23T12:00:00.000Z" },
    ];
    for (const change of changes) {
      const payload: ChatSyncPayload = { ...base, change };
      expect(decodePayload(encodePayload(payload))).toEqual(payload);
    }
  });

  it("a change this client does not know, or a malformed one, reads as an unknown kind: acked and ignored", () => {
    expect(decodeChatSyncChange({ type: "labelled", label: "work" })).toBeNull();
    expect(decodeChatSyncChange({ type: "pinned", value: "yes" })).toBeNull();
    expect(decodeChatSyncChange({ type: "deleted", through: "yesterday-ish" })).toBeNull();
    expect(decodeChatSyncChange(null)).toBeNull();
    const newer = { ...base, change: { type: "from-the-future" } } as unknown as ChatSyncPayload;
    expect(decodePayload(encodePayload(newer))).toMatchObject({ kind: "unknown", sentKind: "chat-sync" });
  });
});

describe("FL-1 end to end: one member's devices, and the other member", () => {
  async function setUp() {
    const server = twoPeopleServer();
    const phone = await addDevice(server, ASHA);
    const laptop = await addDevice(server, ASHA, { sameIdentityAs: phone });
    const ben = await addDevice(server, BEN);
    const all = [phone, laptop, ben];
    const conversation = await phone.messenger.openDirect(BEN);
    await phone.messenger.sendText(conversation.id, "Dinner at seven?");
    await settle(all);
    await ben.messenger.sendText(conversation.id, "Yes, see you there");
    await settle(all);
    return { server, phone, laptop, ben, all, id: conversation.id };
  }

  const ownOnlySends = (server: FakeUpServer) =>
    server.sends.filter((send) => (send.body as { ownDevicesOnly?: boolean }).ownDevicesOnly === true);
  const chat = (device: TestDevice, id: string) => device.store.conversation(id)!;

  it("Delete chat empties the chat on this device and the linked one, and the other member keeps theirs and hears nothing", async () => {
    const { server, phone, laptop, ben, all, id } = await setUp();
    expect(await thread(laptop, id)).toHaveLength(2);
    const benEnvelopesBefore = server.sends.filter((send) => send.body.envelopes.some((e) => e.deviceId === ben.deviceId)).length;
    const removed: string[][] = [];
    laptop.messenger.subscribe((event) => {
      if (event.type === "removed") removed.push(event.ids);
    });

    await phone.messenger.deleteChat(id);
    await settle(all);

    expect(await thread(phone, id)).toEqual([]);
    expect(chat(phone, id)).toMatchObject({ last: null, unread: 0 });
    expect(isChatHidden(chat(phone, id))).toBe(true);
    // The linked device did the same, and told its screen.
    expect(await thread(laptop, id)).toEqual([]);
    expect(isChatHidden(chat(laptop, id))).toBe(true);
    expect(removed.flat()).toHaveLength(2);
    // Ben's copy is his.
    expect(await thread(ben, id)).toHaveLength(2);
    expect(chat(ben, id).last).not.toBeNull();
    // The note went to Asha's laptop only: one envelope, marked for own devices, none for Ben.
    const notes = ownOnlySends(server);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body.envelopes.map((e) => e.deviceId)).toEqual([laptop.deviceId]);
    expect(server.sends.filter((send) => send.body.envelopes.some((e) => e.deviceId === ben.deviceId))).toHaveLength(benEnvelopesBefore);
    expect(phone.store.outbox()).toEqual([]);

    // Something new brings the chat back on both, with only the new message in it.
    await ben.messenger.sendText(id, "Still on?");
    await settle(all);
    for (const device of [phone, laptop]) {
      expect((await thread(device, id)).map((m) => m.body)).toEqual(["Still on?"]);
      expect(isChatHidden(chat(device, id))).toBe(false);
    }
  });

  it("pin, archive and mark as unread reach the linked device; opening the chat clears the mark on both", async () => {
    const { server, phone, laptop, all, id } = await setUp();

    await phone.messenger.setPinned(id, true);
    await settle(all);
    expect(chat(laptop, id).pinnedAt).toBeTruthy();

    await phone.messenger.setArchived(id, true);
    await settle(all);
    expect(chat(laptop, id)).toMatchObject({ archived: true, pinnedAt: null });

    await phone.messenger.setMarkedUnread(id, true);
    await settle(all);
    expect(isChatUnread(chat(phone, id))).toBe(true);
    expect(isChatUnread(chat(laptop, id))).toBe(true);

    // Opening the chat on the laptop reads it there and on the phone.
    laptop.messenger.setViewing(id);
    await settle(all);
    expect(isChatUnread(chat(laptop, id))).toBe(false);
    expect(isChatUnread(chat(phone, id))).toBe(false);

    // Every one of those was a note for own devices; none was a message to Ben.
    expect(ownOnlySends(server).every((send) => send.body.envelopes.every((e) => e.deviceId === laptop.deviceId || e.deviceId === phone.deviceId))).toBe(true);
    expect(ownOnlySends(server).length).toBeGreaterThanOrEqual(4);
    // Marking a chat that is already marked changes nothing and sends nothing.
    const before = server.sends.length;
    await phone.messenger.setMarkedUnread(id, false);
    await settle(all);
    expect(server.sends.length).toBe(before);
  });

  it("a member with one device sends nothing at all for these", async () => {
    const { server, ben, all, id } = await setUp();
    const before = server.sends.length;
    await ben.messenger.setPinned(id, true);
    await ben.messenger.setMarkedUnread(id, true);
    await ben.messenger.deleteChat(id);
    await settle(all);
    expect(server.sends.length).toBe(before);
    expect(ben.store.outbox()).toEqual([]);
    expect(await thread(ben, id)).toEqual([]);
  });

  it("a chat-sync from the other member changes nothing: nobody else can delete, pin or archive your chat", async () => {
    const { phone, ben, all, id } = await setUp();
    const forged = async (change: ChatSyncPayload["change"], n: number) => {
      const payload: ChatSyncPayload = {
        v: 1,
        kind: "chat-sync",
        id: `${n}`.padStart(32, "0"),
        conversationId: id,
        sentAt: "2026-12-23T12:00:00.000Z",
        change,
      };
      const message = await ben.crypto.encrypt({ name: ASHA, deviceId: phone.deviceNumber }, encodePayload(payload));
      const envelope: ReceivedEnvelope = {
        id: `env_${`${n}`.padStart(32, "f")}`,
        conversationId: id,
        senderUserId: BEN,
        senderDeviceId: ben.deviceId,
        senderDeviceNumber: ben.deviceNumber,
        type: message.messageType,
        ciphertext: toBase64(message.body),
        receivedAt: "2099-01-01T00:00:00.000Z",
      };
      await phone.messenger.receive(envelope);
    };
    await forged({ type: "deleted", through: "2099-01-01T00:00:00.000Z" }, 1);
    await forged({ type: "pinned", value: true }, 2);
    await forged({ type: "archived", value: true }, 3);
    await forged({ type: "unread", value: true }, 4);
    await settle(all);
    expect(await thread(phone, id)).toHaveLength(2);
    const kept = chat(phone, id);
    expect(kept.last).not.toBeNull();
    expect(kept.pinnedAt ?? null).toBeNull();
    expect(Boolean(kept.archived)).toBe(false);
    expect(Boolean(kept.markedUnread)).toBe(false);
  });

  it("a message that reached the linked device after the deletion was made survives it", async () => {
    const { phone, laptop, ben, all, id } = await setUp();
    // The phone goes quiet, then deletes; meanwhile Ben writes, and only the laptop hears it at first.
    phone.socket?.stop();
    const through = (await thread(laptop, id)).at(-1)!.sortAt;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await ben.messenger.sendText(id, "One more thing");
    await settle([laptop, ben]);
    expect(await thread(laptop, id)).toHaveLength(3);
    // The deletion, as the laptop would receive it from the phone, covering only what was there before.
    const payload: ChatSyncPayload = { v: 1, kind: "chat-sync", id: "9".padStart(32, "0"), conversationId: id, sentAt: through, change: { type: "deleted", through } };
    const message = await phone.crypto.encrypt({ name: ASHA, deviceId: laptop.deviceNumber }, encodePayload(payload));
    await laptop.messenger.receive({
      id: `env_${"9".padStart(32, "e")}`,
      conversationId: id,
      senderUserId: ASHA,
      senderDeviceId: phone.deviceId,
      senderDeviceNumber: phone.deviceNumber,
      type: message.messageType,
      ciphertext: toBase64(message.body),
      receivedAt: new Date(Date.parse(through) + 5000).toISOString(),
    });
    await settle(all);
    const left = await thread(laptop, id);
    expect(left.map((m) => m.body)).toEqual(["One more thing"]);
    expect(isChatHidden(chat(laptop, id))).toBe(false);
    expect(chat(laptop, id).last?.preview).toBe("One more thing");
  });
});
