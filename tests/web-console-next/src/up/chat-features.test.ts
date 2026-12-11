import {
  MAX_REACTION_EMOJI_LENGTH,
  MAX_REPLY_EXCERPT_LENGTH,
  WireError,
  decodePayload,
  encodePayload,
  type ReactionPayload,
  type TextPayload,
  type TypingPayload,
} from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";

function twoPeopleServer(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopAll();
});

describe("UP-17 wire payloads: replies, reactions, typing", () => {
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-11T00:00:00.000Z",
  };

  it("round-trips text payload with replyTo quote and validates excerpt length", () => {
    const payload: TextPayload = {
      ...base,
      kind: "text",
      body: "On my way!",
      replyTo: {
        messageId: "fedcba9876543210fedcba9876543210",
        senderUserId: ASHA,
        excerpt: "Are we still on for 7?",
      },
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);

    const bad: TextPayload = {
      ...payload,
      replyTo: { ...payload.replyTo!, excerpt: "x".repeat(MAX_REPLY_EXCERPT_LENGTH + 1) },
    };
    expect(() => decodePayload(encodePayload(bad))).toThrow(WireError);
  });

  it("round-trips reaction payloads (set and remove) and validates emoji length", () => {
    const set: ReactionPayload = {
      ...base,
      kind: "reaction",
      targetId: "fedcba9876543210fedcba9876543210",
      emoji: "❤️",
    };
    expect(decodePayload(encodePayload(set))).toEqual(set);

    const remove: ReactionPayload = { ...set, emoji: "" };
    expect(decodePayload(encodePayload(remove))).toEqual(remove);

    const tooLong: ReactionPayload = { ...set, emoji: "a".repeat(MAX_REACTION_EMOJI_LENGTH + 1) };
    expect(() => decodePayload(encodePayload(tooLong))).toThrow(WireError);
  });

  it("round-trips typing payloads", () => {
    const started: TypingPayload = { ...base, kind: "typing", action: "started" };
    const stopped: TypingPayload = { ...base, kind: "typing", action: "stopped" };
    expect(decodePayload(encodePayload(started))).toEqual(started);
    expect(decodePayload(encodePayload(stopped))).toEqual(stopped);
  });
});

describe("UP-17 end-to-end: replies, reactions, read receipts, typing", () => {
  it("delivers replies with quotes and emoji reactions (set and toggle-off) on both sides", async () => {
    const server = twoPeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    const first = await asha.messenger.sendText(conv.id, "Dinner at seven?");
    await settle([asha, ben]);

    // Ben replies quoting Asha's message
    await ben.messenger.sendText(conv.id, "Yes, see you there!", {
      replyTo: { messageId: first.id, senderUserId: ASHA, excerpt: first.body! },
    });
    await settle([asha, ben]);

    const ashaMsgs = await thread(asha, conv.id);
    const replyOnAsha = ashaMsgs.find((m) => m.body === "Yes, see you there!");
    expect(replyOnAsha?.replyTo).toEqual({
      messageId: first.id,
      senderUserId: ASHA,
      excerpt: "Dinner at seven?",
    });

    // Ben reacts 👍 to Asha's first message -> appears on both sides
    await ben.messenger.sendReaction(conv.id, first.id, "👍");
    await settle([asha, ben]);

    expect((await asha.store.message(first.id))?.reactions).toEqual({ [BEN]: "👍" });
    expect((await ben.store.message(first.id))?.reactions).toEqual({ [BEN]: "👍" });

    // Ben toggles 👍 off -> removed on both sides
    await ben.messenger.sendReaction(conv.id, first.id, "👍");
    await settle([asha, ben]);

    expect((await asha.store.message(first.id))?.reactions).toBeUndefined();
    expect((await ben.store.message(first.id))?.reactions).toBeUndefined();
  });

  it("turns ticks accent (read) when read receipts are on, and keeps them delivered (grey) when off on either side", async () => {
    const server = twoPeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    const m1 = await asha.messenger.sendText(conv.id, "Read me");
    await settle([asha, ben]);
    expect((await asha.store.message(m1.id))?.status).toBe("delivered");

    // 1. Both have read receipts ON -> Ben views conversation -> Asha sees "read"
    ben.messenger.setViewing(conv.id);
    await settle([asha, ben]);
    expect((await asha.store.message(m1.id))?.status).toBe("read");

    // 2. Ben turns read receipts OFF -> Asha sends m2 -> Ben views -> Asha stays "delivered"
    ben.messenger.setReadReceiptsEnabled(false);
    const m2 = await asha.messenger.sendText(conv.id, "Ben has receipts off");
    await settle([asha, ben]);
    expect((await asha.store.message(m2.id))?.status).toBe("delivered");

    // 3. Ben turns read receipts back ON, Asha turns read receipts OFF -> Ben sends read receipt, Asha ignores -> stays "delivered"
    ben.messenger.setReadReceiptsEnabled(true);
    asha.messenger.setReadReceiptsEnabled(false);
    const m3 = await asha.messenger.sendText(conv.id, "Asha has receipts off");
    await settle([asha, ben]);
    expect((await asha.store.message(m3.id))?.status).toBe("delivered");
  });

  it("shows typing indicator in real time and stores nothing in Mailbox storage", async () => {
    const server = twoPeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    // Establish session with one real message
    await asha.messenger.sendText(conv.id, "Hey");
    await settle([asha, ben]);

    // Check Mailbox has 0 stored envelopes before typing
    expect(server.mailboxes.get(ben.deviceId)?.length ?? 0).toBe(0);

    // Asha starts typing
    await asha.messenger.sendTyping(conv.id, "started");
    await settle([asha, ben]);

    expect(ben.messenger.typingUsers(conv.id)).toEqual([ASHA]);
    // Ephemeral typing left NOTHING in Mailbox storage!
    expect(server.mailboxes.get(ben.deviceId)?.length ?? 0).toBe(0);

    // Asha stops typing
    await asha.messenger.sendTyping(conv.id, "stopped");
    await settle([asha, ben]);
    expect(ben.messenger.typingUsers(conv.id)).toEqual([]);
  });
});
