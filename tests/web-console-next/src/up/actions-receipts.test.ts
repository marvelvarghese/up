import { applyReceipt, initialReceipts, messageInfo, statusFromReceipts } from "@web-console-next/lib/up/actions/receipts";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, type ConversationRecord, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { decodePayload, encodePayload, type ReceiptPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, connect, settle, stopAll, tick } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
    { userId: DAVE, displayName: "Dave Patel", email: "dave@example.com", role: "viewer" },
  ]);
  s.now = () => new Date(tick());
  return s;
}

afterEach(() => {
  stopAll();
});

const group = (memberIds: string[]): Pick<ConversationRecord, "kind" | "memberIds"> => ({ kind: "group", memberIds });

describe("AC-5: the ticks, from a line per recipient", () => {
  const sent: StoredMessage = {
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_1",
    sortAt: "2026-12-23T10:00:00.000Z",
    sentAt: "2026-12-23T10:00:00.000Z",
    kind: "text",
    senderUserId: ASHA,
    mine: true,
    body: "Hello",
    status: "sent",
    format: 2,
    receipts: { [BEN]: {}, [CHIARA]: {} },
  };
  const everyone = group([ASHA, BEN, CHIARA]);

  it("two ticks only when every recipient has it; coloured only when every one of them has read it", () => {
    const one = applyReceipt(sent, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:00:05.000Z" })!;
    expect(one.status).toBe("sent");
    expect(one.receipts).toEqual({ [BEN]: { deliveredAt: "2026-12-23T10:00:05.000Z" }, [CHIARA]: {} });
    const both = applyReceipt(one, everyone, { from: CHIARA, type: "delivered", at: "2026-12-23T10:00:09.000Z" })!;
    expect(both.status).toBe("delivered");
    const oneRead = applyReceipt(both, everyone, { from: BEN, type: "read", at: "2026-12-23T10:01:00.000Z" })!;
    expect(oneRead.status).toBe("delivered");
    expect(oneRead.receipts![BEN]).toEqual({ deliveredAt: "2026-12-23T10:00:05.000Z", readAt: "2026-12-23T10:01:00.000Z" });
    const allRead = applyReceipt(oneRead, everyone, { from: CHIARA, type: "read", at: "2026-12-23T10:02:00.000Z" })!;
    expect(allRead.status).toBe("read");
  });

  it("a receipt that says nothing new changes nothing, and the first time is the one kept", () => {
    const one = applyReceipt(sent, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:00:05.000Z" })!;
    expect(applyReceipt(one, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:09:00.000Z" })).toBeNull();
    // A read with no delivered before it counts as both.
    const read = applyReceipt(sent, everyone, { from: CHIARA, type: "read", at: "2026-12-23T10:03:00.000Z" })!;
    expect(read.receipts![CHIARA]).toEqual({ deliveredAt: "2026-12-23T10:03:00.000Z", readAt: "2026-12-23T10:03:00.000Z" });
    expect(applyReceipt(read, everyone, { from: CHIARA, type: "read", at: "2026-12-23T10:04:00.000Z" })).toBeNull();
  });

  it("someone with read receipts off does not hold the colour back, and alone never gives it", () => {
    let m = applyReceipt(sent, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:00:05.000Z", reads: false })!;
    expect(m.receipts![BEN]).toEqual({ deliveredAt: "2026-12-23T10:00:05.000Z", readsOff: true });
    m = applyReceipt(m, everyone, { from: CHIARA, type: "delivered", at: "2026-12-23T10:00:06.000Z" })!;
    expect(m.status).toBe("delivered");
    m = applyReceipt(m, everyone, { from: CHIARA, type: "read", at: "2026-12-23T10:00:07.000Z" })!;
    expect(m.status).toBe("read");
    // Everyone off: delivered is as far as it goes.
    const allOff: StoredMessage["receipts"] = { [BEN]: { deliveredAt: "t", readsOff: true }, [CHIARA]: { deliveredAt: "t", readsOff: true } };
    expect(statusFromReceipts(allOff!, everyone)).toBe("delivered");
    // They turn receipts back on and read it: the line says so.
    const back = applyReceipt({ ...sent, receipts: allOff! }, everyone, { from: BEN, type: "read", at: "2026-12-23T11:00:00.000Z" })!;
    expect(back.receipts![BEN]).toEqual({ deliveredAt: "t", readAt: "2026-12-23T11:00:00.000Z" });
  });

  it("someone who has left the group no longer holds the ticks back; someone who joined later is not waited for", () => {
    const benOnly = applyReceipt(sent, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:00:05.000Z" })!;
    expect(benOnly.status).toBe("sent");
    // Chiara left without ever receiving it: the next receipt is counted against who is still there.
    const withoutChiara = group([ASHA, BEN, DAVE]);
    const read = applyReceipt(benOnly, withoutChiara, { from: BEN, type: "read", at: "2026-12-23T10:05:00.000Z" })!;
    expect(read.status).toBe("read");
    expect(messageInfo(read, withoutChiara).rows.find((row) => row.userId === CHIARA)).toMatchObject({ left: true, deliveredAt: null });
    // Dave joined after it was sent: no line, no wait.
    expect(messageInfo(read, withoutChiara).rows.map((row) => row.userId).sort()).toEqual([BEN, CHIARA].sort());
  });

  it("ticks never go backwards, a failed message that was in fact delivered is corrected, a blocked one is left alone", () => {
    const read: StoredMessage = { ...sent, status: "read", receipts: { [BEN]: {}, [CHIARA]: {} } };
    const next = applyReceipt(read, everyone, { from: BEN, type: "delivered", at: "2026-12-23T10:00:05.000Z" })!;
    expect(next.status).toBe("read");
    const failed: StoredMessage = { ...sent, status: "failed", receipts: { [BEN]: {} } };
    expect(applyReceipt(failed, { kind: "direct", memberIds: [ASHA, BEN] }, { from: BEN, type: "delivered", at: "t" })?.status).toBe("delivered");
    expect(applyReceipt({ ...sent, status: "blocked" }, everyone, { from: BEN, type: "delivered", at: "t" })).toBeNull();
    expect(applyReceipt({ ...sent, mine: false }, everyone, { from: BEN, type: "delivered", at: "t" })).toBeNull();
  });

  it("a new message starts with a line for each other member", () => {
    const conversation = { kind: "group", memberIds: [ASHA, BEN, CHIARA] } as ConversationRecord;
    expect(initialReceipts(conversation, ASHA)).toEqual({ [BEN]: {}, [CHIARA]: {} });
    expect(statusFromReceipts({}, conversation)).toBeNull();
  });
});

describe("AC-5 wire: a delivered receipt can say read receipts are off", () => {
  const base = { v: 1 as const, id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z" };
  const ids = ["fedcba9876543210fedcba9876543210"];

  it("round-trips with and without the mark; only `false` means anything", () => {
    const off: ReceiptPayload = { ...base, kind: "receipt", receipt: { type: "delivered", ids, reads: false } };
    expect(decodePayload(encodePayload(off))).toEqual(off);
    const plain: ReceiptPayload = { ...base, kind: "receipt", receipt: { type: "delivered", ids } };
    expect(decodePayload(encodePayload(plain))).toEqual(plain);
    const odd = { ...base, kind: "receipt", receipt: { type: "delivered", ids, reads: true } } as unknown as ReceiptPayload;
    expect(decodePayload(encodePayload(odd))).toEqual(plain);
  });
});

describe("AC-5: receipts through the messenger", () => {
  it("in a group of three the sender sees two ticks only when both others have it, and Message info has each one's times", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA, { connect: false });
    await settle([asha, ben, chiara]);
    const created = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara]);

    const sent = await asha.messenger.sendText(created.id, "Nets at dawn");
    await settle([asha, ben, chiara]);
    // Ben has it; Chiara is offline: one tick still, and the list's preview says the same.
    let stored = (await asha.store.message(sent.id))!;
    expect(stored.status).toBe("sent");
    expect(asha.store.conversation(created.id)?.last?.status).toBe("sent");
    let info = messageInfo(stored, asha.store.conversation(created.id)!);
    expect(info.known).toBe(true);
    expect(info.rows.find((row) => row.userId === BEN)?.deliveredAt).not.toBeNull();
    expect(info.rows.find((row) => row.userId === CHIARA)).toMatchObject({ deliveredAt: null, readAt: null });

    // Chiara comes online: now everyone has it.
    connect(s, chiara);
    await settle([asha, ben, chiara]);
    stored = (await asha.store.message(sent.id))!;
    expect(stored.status).toBe("delivered");
    expect(asha.store.conversation(created.id)?.last?.status).toBe("delivered");

    // Ben reads it: still grey. Chiara reads it: coloured.
    await ben.messenger.markRead(created.id);
    await settle([asha, ben, chiara]);
    stored = (await asha.store.message(sent.id))!;
    expect(stored.status).toBe("delivered");
    expect(stored.receipts![BEN]!.readAt).toBeDefined();
    await chiara.messenger.markRead(created.id);
    await settle([asha, ben, chiara]);
    stored = (await asha.store.message(sent.id))!;
    expect(stored.status).toBe("read");
    info = messageInfo(stored, asha.store.conversation(created.id)!);
    for (const row of info.rows) {
      expect(row.deliveredAt).not.toBeNull();
      expect(row.readAt).not.toBeNull();
      expect(row.readsOff).toBe(false);
    }
    // The others' copies of the message carry no receipts: those are the sender's.
    expect((await ben.store.message(sent.id))?.receipts).toBeUndefined();
  });

  it("a member with read receipts off is reported as such, and the rest decide the colour", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    ben.messenger.setReadReceiptsEnabled(false);
    await settle([asha, ben, chiara]);
    const created = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara]);
    const sent = await asha.messenger.sendText(created.id, "Tide at six");
    await settle([asha, ben, chiara]);
    await ben.messenger.markRead(created.id);
    await chiara.messenger.markRead(created.id);
    await settle([asha, ben, chiara]);

    const stored = (await asha.store.message(sent.id))!;
    expect(stored.receipts![BEN]).toMatchObject({ readsOff: true });
    expect(stored.receipts![BEN]!.readAt).toBeUndefined();
    expect(stored.receipts![CHIARA]!.readAt).toBeDefined();
    expect(stored.status).toBe("read");
  });

  it("a direct chat behaves as before: delivered, then read", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Hello");
    await settle([asha, ben]);
    expect((await asha.store.message(sent.id))?.status).toBe("delivered");
    await ben.messenger.markRead(conv.id);
    await settle([asha, ben]);
    const stored = (await asha.store.message(sent.id))!;
    expect(stored.status).toBe("read");
    expect(Object.keys(stored.receipts!)).toEqual([BEN]);
    expect(stored.format).toBe(2);
  });
});

describe("AC-5: a history stored before this task", () => {
  it("opens without error, shows what is known, and goes on working by the old rule", async () => {
    // A store as the code before AC-5 wrote it: own messages with a status and no receipts.
    const backend = memoryBackend();
    const before = await MessageStore.open(backend, "legacy");
    const conversation: ConversationRecord = {
      id: "cnv_0123456789abcdef0123456789abcdef",
      kind: "group",
      peerUserId: null,
      memberIds: [ASHA, BEN, CHIARA],
      memberRoles: { [ASHA]: "admin", [BEN]: "member", [CHIARA]: "member" },
      groupName: "Pier",
      devices: null,
      last: null,
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      unread: 0,
      createdAt: "2026-12-01T09:00:00.000Z",
    };
    const old = (id: string, status: NonNullable<StoredMessage["status"]>): StoredMessage => ({
      id: id.repeat(32),
      conversationId: conversation.id,
      sortAt: `2026-12-01T10:00:0${id}.000Z`,
      sentAt: `2026-12-01T10:00:0${id}.000Z`,
      kind: "text",
      senderUserId: ASHA,
      mine: true,
      body: `Old ${id}`,
      status,
    });
    await before.commit({ conversations: [conversation], messages: [old("1", "sent"), old("2", "delivered"), old("3", "read")] });
    before.close();

    const store = await MessageStore.open(backend, "legacy");
    const messages = await store.page(conversation.id, null, 10);
    expect(messages.map((m) => [m.body, m.status, m.receipts, m.format])).toEqual([
      ["Old 1", "sent", undefined, undefined],
      ["Old 2", "delivered", undefined, undefined],
      ["Old 3", "read", undefined, undefined],
    ]);
    // Message info says the per-person lines are not known, rather than inventing them.
    expect(messageInfo(messages[1]!, conversation)).toEqual({ known: false, rows: [] });

    // A receipt that arrives now: recorded for that person, and the old rule for the ticks (the first one moves them).
    const next = applyReceipt(messages[0]!, conversation, { from: BEN, type: "delivered", at: "2026-12-23T10:00:00.000Z" })!;
    expect(next.status).toBe("delivered");
    expect(messageInfo(next, conversation)).toEqual({
      known: false,
      rows: [{ userId: BEN, deliveredAt: "2026-12-23T10:00:00.000Z", readAt: null, readsOff: false, left: false }],
    });
    // Ticks already further along stay where they were.
    expect(applyReceipt(messages[2]!, conversation, { from: BEN, type: "delivered", at: "2026-12-23T10:00:00.000Z" })?.status).toBe("read");
    await store.commit({ messages: [next] });
    const kept = (await store.message(next.id))!;
    expect(kept.receipts).toEqual({ [BEN]: { deliveredAt: "2026-12-23T10:00:00.000Z" } });
    // It is still an old-format message: Ben's line is not mistaken for the whole group.
    expect(kept.format).toBeUndefined();
    expect(applyReceipt(kept, conversation, { from: BEN, type: "read", at: "2026-12-23T10:05:00.000Z" })?.status).toBe("read");
    expect(messageInfo(kept, conversation).known).toBe(false);
  });
});
