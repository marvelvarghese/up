// up-flow FL-5: where the unread messages start, how many are still below,
// and a read receipt for every message that was shown.
import { messageSortKey, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { FLOW_STRINGS } from "@web-console-next/lib/up/flow/strings";
import { countsAsUnread, firstUnread, keyBefore, receiptsOwed, unreadAfter } from "@web-console-next/lib/up/flow/unread";
import { MAX_RECEIPT_IDS } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, connect, settle, stopAll, thread } from "./chat-harness";

const C = "cnv_0123456789abcdef0123456789abcdef";

function message(n: number, over: Partial<StoredMessage> = {}): StoredMessage {
  const at = new Date(Date.parse("2026-12-23T10:00:00.000Z") + n * 60_000).toISOString();
  return { id: String(n).padStart(32, "0"), conversationId: C, sortAt: at, sentAt: at, kind: "text", senderUserId: BEN, mine: false, body: `m${n}`, ...over };
}

afterEach(() => {
  stopAll();
});

describe("FL-5 where the unread messages start", () => {
  // 0 theirs, 1 mine, 2 theirs, 3 a notice, 4 theirs, 5 mine, 6 theirs (could not be decrypted), 7 theirs.
  const messages = [
    message(0),
    message(1, { mine: true, senderUserId: ASHA }),
    message(2),
    message(3, { kind: "group_event" }),
    message(4),
    message(5, { mine: true, senderUserId: ASHA }),
    message(6, { kind: "undecryptable" }),
    message(7),
  ];

  it("counts what the chat's record counted: other people's messages, readable or not; never one's own or a notice", () => {
    expect(messages.map(countsAsUnread)).toEqual([true, false, true, false, true, false, true, true]);
  });

  it("a call notice counts exactly when the record counted it: a missed incoming call, and no other call (up-calls CL-2)", () => {
    const call = (n: number, direction: "incoming" | "outgoing", outcome: "missed" | "completed" | "declined") =>
      message(n, {
        kind: "call",
        mine: direction === "outgoing",
        senderUserId: direction === "outgoing" ? ASHA : BEN,
        call: { callId: `call-${n}`, media: "audio", direction, outcome, elsewhere: false, durationSeconds: outcome === "completed" ? 30 : null },
      });
    const missed = call(11, "incoming", "missed");
    expect(countsAsUnread(missed)).toBe(true);
    expect(countsAsUnread(call(12, "incoming", "completed"))).toBe(false);
    expect(countsAsUnread(call(13, "incoming", "declined"))).toBe(false);
    expect(countsAsUnread(call(14, "outgoing", "missed"))).toBe(false);
    // The divider treats it as any unread message: two unread, the missed call first.
    const thread = [message(10), call(12, "incoming", "completed"), missed, message(15)];
    expect(firstUnread(thread, 2)).toEqual({ id: missed.id, complete: true });
    expect(firstUnread(thread, 3)).toEqual({ id: message(10).id, complete: true });
  });

  it("is the first of the newest N unread messages", () => {
    expect(firstUnread(messages, 0)).toEqual({ id: null, complete: true });
    expect(firstUnread(messages, 1)).toEqual({ id: message(7).id, complete: true });
    expect(firstUnread(messages, 2)).toEqual({ id: message(6).id, complete: true });
    expect(firstUnread(messages, 3)).toEqual({ id: message(4).id, complete: true });
    expect(firstUnread(messages, 5)).toEqual({ id: message(0).id, complete: true });
  });

  it("says when the first unread message is further back than what is loaded", () => {
    expect(firstUnread(messages, 9)).toEqual({ id: message(0).id, complete: false });
    expect(firstUnread([], 3)).toEqual({ id: null, complete: false });
  });

  it("everything before the divider has been read; what is after it and not yet seen is still unread", () => {
    const divider = firstUnread(messages, 3).id!;
    const seen = keyBefore(messages, divider);
    expect(seen).toBe(messageSortKey(message(3)));
    expect(unreadAfter(messages, seen)).toBe(3);
    // Message 4 has been on screen: two are left below.
    expect(unreadAfter(messages, messageSortKey(message(4)))).toBe(2);
    // One's own message in between does not count.
    expect(unreadAfter(messages, messageSortKey(message(5)))).toBe(2);
    expect(unreadAfter(messages, messageSortKey(message(7)))).toBe(0);
    // Nothing seen at all (the divider is the very first message): all five.
    expect(keyBefore(messages, message(0).id)).toBeNull();
    expect(unreadAfter(messages, null)).toBe(5);
  });

  it("a receipt is owed for a shown message of someone else's that has none yet, once", () => {
    const shown = [message(1, { mine: true }), message(2), message(4, { readReceiptSent: true }), message(6, { kind: "undecryptable" }), message(7)];
    expect(receiptsOwed(shown, new Set())).toEqual([message(2).id, message(7).id]);
    expect(receiptsOwed(shown, new Set([message(2).id]))).toEqual([message(7).id]);
  });

  it("the words are whole sentences, singular and plural", () => {
    expect(FLOW_STRINGS.unreadMessages).toBe("Unread messages");
    expect(FLOW_STRINGS.unreadBelow(1)).toBe("1 unread message below");
    expect(FLOW_STRINGS.unreadBelow(12)).toBe("12 unread messages below");
  });
});

describe("FL-5 read receipts for what was shown", () => {
  async function setUp(count: number) {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    const sent: string[] = [];
    for (let n = 0; n < count; n++) sent.push((await asha.messenger.sendText(conversation.id, `Message ${n}`)).id);
    await settle([asha, ben], 80);
    return { server, asha, ben, id: conversation.id, sent };
  }
  const statuses = async (device: Awaited<ReturnType<typeof setUp>>["asha"], id: string) => (await thread(device, id)).map((m) => m.status);

  it("opening a chat reads the newest sixty; showing an older message reads that one too, however far back", async () => {
    const { asha, ben, id, sent } = await setUp(70);
    expect(new Set(await statuses(asha, id))).toEqual(new Set(["delivered"]));

    ben.messenger.setViewing(id);
    await settle([asha, ben], 80);
    const afterOpen = await statuses(asha, id);
    // The ten oldest are beyond the page that opening covers.
    expect(afterOpen.slice(0, 10)).toEqual(Array(10).fill("delivered"));
    expect(afterOpen.slice(10)).toEqual(Array(60).fill("read"));

    // Ben scrolls up: three of the old ones come on screen.
    await ben.messenger.markShown(id, [sent[2]!, sent[3]!, sent[4]!]);
    await settle([asha, ben], 80);
    const afterShown = await statuses(asha, id);
    expect(afterShown.slice(0, 10)).toEqual(["delivered", "delivered", "read", "read", "read", "delivered", "delivered", "delivered", "delivered", "delivered"]);

    // Shown again: nothing more is sent.
    const sends = ben.api.calls.length;
    await ben.messenger.markShown(id, [sent[2]!, sent[3]!]);
    await settle([asha, ben]);
    expect(ben.api.calls.length).toBe(sends);
    expect(ben.store.outbox()).toEqual([]);
  }, 60_000);

  it("sends nothing for one's own messages, for another chat's, with receipts turned off, or for nothing", async () => {
    const { asha, ben, id, sent } = await setUp(3);
    const before = ben.api.calls.length;
    await ben.messenger.markShown(id, []);
    await asha.messenger.markShown(id, sent); // Asha's own messages
    await ben.messenger.markShown("cnv_00000000000000000000000000000000", sent);
    ben.messenger.setReadReceiptsEnabled(false);
    await ben.messenger.markShown(id, sent);
    await settle([asha, ben]);
    expect(ben.api.calls.length).toBe(before);
    expect(new Set(await statuses(asha, id))).toEqual(new Set(["delivered"]));

    ben.messenger.setReadReceiptsEnabled(true);
    await ben.messenger.markShown(id, sent);
    await settle([asha, ben]);
    expect(new Set(await statuses(asha, id))).toEqual(new Set(["read"]));
  }, 60_000);

  it("receipts that wait together are not cut off at the limit of one receipt: every shown message is acknowledged", async () => {
    const { asha, ben, id, sent } = await setUp(6);
    // Offline: three receipts queue up, the first two filling one receipt between them.
    const realSend = ben.api.sendMessage;
    let offline = true;
    ben.api.sendMessage = async (...args) => {
      if (offline) throw Object.assign(new TypeError("Failed to fetch"), { status: 0 });
      return realSend(...args);
    };
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `${String(i).padStart(4, "0")}${"f".repeat(28)}`);
    // Two receipts already waiting that name other ids (as a long scroll would), to fill the first receipt.
    const stamp = () => new Date().toISOString();
    const began = ben.store.conversation(id)!.createdAt;
    await ben.store.commit({
      outbox: [0, 1].map((k) => {
        const at = stamp();
        const rid = `${k}`.padStart(32, "a");
        return {
          id: rid,
          conversationId: id,
          // Queued just after the chat began: before the real receipt below, and recent (the outbox gives up on a week-old entry, HD-10).
          createdAt: new Date(Date.parse(began) + k + 1).toISOString(),
          payload: { v: 1 as const, kind: "receipt" as const, id: rid, conversationId: id, sentAt: at, receipt: { type: "read" as const, ids: filler(MAX_RECEIPT_IDS).map((f) => `${k}${f.slice(1)}`) } },
          attempt: null,
          tries: 0,
        };
      }),
    });
    await ben.messenger.markShown(id, sent);
    await settle([asha, ben]);
    expect(ben.store.outbox().filter((entry) => entry.payload.kind === "receipt" && entry.payload.receipt.type === "read")).toHaveLength(3);

    offline = false;
    ben.messenger.pump();
    await settle([asha, ben], 120);
    expect(ben.store.outbox()).toEqual([]);
    // The third receipt, with the real ids, was not dropped when the first two filled a receipt.
    expect(new Set(await statuses(asha, id))).toEqual(new Set(["read"]));
  }, 60_000);
  it("a backlog larger than one mailbox page (500) arriving at once: all of it is unread, and the divider is at its first message", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "Read before the trip");
    await settle([asha, ben]);
    await ben.messenger.sendText(conversation.id, "Read too");
    await settle([asha, ben]);
    asha.messenger.setViewing(conversation.id);
    await asha.messenger.markRead(conversation.id);
    await settle([asha, ben]);
    asha.messenger.setViewing(null);
    expect(asha.store.conversation(conversation.id)!.unread).toBe(0);

    // Asha's device goes away; 520 messages wait for it in the mailbox.
    asha.socket?.stop();
    const BACKLOG = 520;
    const first = (await ben.messenger.sendText(conversation.id, "Backlog 0")).id;
    for (let n = 1; n < BACKLOG; n++) await ben.messenger.sendText(conversation.id, `Backlog ${n}`);
    await settle([ben], 120);
    expect(asha.store.conversation(conversation.id)!.unread).toBe(0);

    // Back: the whole backlog is delivered, every message once.
    connect(server, asha);
    await settle([asha, ben], 400);
    const record = asha.store.conversation(conversation.id)!;
    expect(record.unread).toBe(BACKLOG);
    const all = await thread(asha, conversation.id);
    expect(all.filter((message) => message.body?.startsWith("Backlog ")).length).toBe(BACKLOG);

    // The chat opens on its newest page, where the first unread message is further back than what is loaded...
    const newest = await asha.store.page(conversation.id, null, 60);
    expect(firstUnread(newest, record.unread).complete).toBe(false);
    // ...and within the look-back the divider lands exactly on the backlog's first message, after what was read.
    const lookedBack = await asha.store.page(conversation.id, null, 600);
    const found = firstUnread(lookedBack, record.unread);
    expect(found).toEqual({ id: first, complete: true });
    const at = lookedBack.findIndex((message) => message.id === first);
    expect(lookedBack[at - 1]!.body).toBe("Read too");
  }, 120_000);
});
