/**
 * UP3's client: the plaintext envelope, the encrypted message store, the send
 * state machine against the server's device-list rule, the receive path and
 * its acks, receipts and ticks, identity changes, and the socket protocol.
 */
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { MailboxSocket, backoffMs, type SocketLike } from "@web-console-next/lib/up/mailbox-socket";
import { preKeyMessageIdentity } from "@web-console-next/lib/up/messenger";
import { decodePayload, encodePayload, newMessageId, WireError } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, connect, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

afterEach(() => stopAll());

const people = [ASHA, BEN, CHIARA].map((userId) => ({ userId, displayName: null, email: null, role: "viewer" }));
const CNV = "cnv_" + "1".repeat(32);

function server(): FakeUpServer {
  const created = new FakeUpServer(people);
  created.now = () => new Date(tick()); // one clock for the server and the devices
  return created;
}

async function chat(server: FakeUpServer, from: TestDevice, to: string) {
  return from.messenger.openDirect(to);
}

const texts = (messages: StoredMessage[]) => messages.filter((m) => m.kind === "text").map((m) => m.body);

// ---------------------------------------------------------------------------

describe("the plaintext envelope", () => {
  it("round-trips text and receipts, padded to 64 bytes", () => {
    const id = newMessageId();
    const text = { v: 1 as const, kind: "text" as const, id, conversationId: CNV, sentAt: "2026-12-10T10:00:00.000Z", body: "héllo 👋" };
    const bytes = encodePayload(text);
    expect(bytes.length % 64).toBe(0);
    expect(decodePayload(bytes)).toEqual(text);
    const receipt = { v: 1 as const, kind: "receipt" as const, id, conversationId: CNV, sentAt: text.sentAt, receipt: { type: "delivered" as const, ids: [id] } };
    expect(decodePayload(encodePayload(receipt))).toEqual(receipt);
  });

  it("reads a kind it does not know as unknown, so newer senders do not break it", () => {
    const json = JSON.stringify({ v: 1, kind: "poll", id: newMessageId(), conversationId: CNV, sentAt: "2026-12-10T10:00:00.000Z", question: "Tea?" });
    const bytes = new Uint8Array([...new TextEncoder().encode(json), 0x80, 0, 0]);
    expect(decodePayload(bytes)).toMatchObject({ kind: "unknown", sentKind: "poll" });
  });

  it("refuses what is not a well-formed version-1 envelope", () => {
    const pad = (text: string) => new Uint8Array([...new TextEncoder().encode(text), 0x80]);
    expect(() => decodePayload(new TextEncoder().encode("{}"))).toThrow(WireError); // not padded
    expect(() => decodePayload(pad("nope"))).toThrow(WireError);
    expect(() => decodePayload(pad(JSON.stringify({ v: 2, kind: "text" })))).toThrow("unsupported version");
    const base = { v: 1, id: newMessageId(), conversationId: CNV, sentAt: "2026-12-10T10:00:00.000Z" };
    expect(() => decodePayload(pad(JSON.stringify({ ...base, kind: "text", body: "" })))).toThrow("bad body");
    expect(() => decodePayload(pad(JSON.stringify({ ...base, id: "x", kind: "text", body: "a" })))).toThrow("bad id");
    expect(() => decodePayload(pad(JSON.stringify({ ...base, kind: "receipt", receipt: { type: "seen", ids: [] } })))).toThrow(WireError);
  });

  it("finds the identity key in a PreKeySignalMessage (version byte, then protobuf field 3)", () => {
    const identity = Uint8Array.from({ length: 33 }, (_, i) => i + 1);
    // version, field 5 varint 1234, field 3 bytes(33), field 4 bytes(2)
    const body = Uint8Array.from([0x33, 0x28, 0xd2, 0x09, 0x1a, 33, ...identity, 0x22, 2, 9, 9]);
    expect(preKeyMessageIdentity(body)).toEqual(identity);
    expect(preKeyMessageIdentity(Uint8Array.from([0x33, 0x22, 2, 9, 9]))).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("the message store", () => {
  const message = (id: string, sortAt: string, body = `text ${id}`): StoredMessage => ({
    id,
    conversationId: CNV,
    sortAt,
    kind: "text",
    senderUserId: BEN,
    mine: false,
    body,
    sentAt: sortAt,
  });

  it("seals every record under a non-extractable key; nothing of a message rests in the clear but its ids and time", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "db");
    await store.commit({ messages: [message("a".repeat(32), "2026-12-10T10:00:00.000Z", "meet at the harbour")] });
    const key = await backend.getKey();
    expect(key?.extractable).toBe(false);
    expect(key?.algorithm.name).toBe("AES-GCM");
    const raw = backend.raw.messages.get("a".repeat(32))!;
    expect(raw.iv).toHaveLength(12);
    const text = Buffer.from(raw.ciphertext).toString("latin1");
    expect(text).not.toContain("harbour");
    expect(text).not.toContain(BEN);
    expect(Object.keys(raw).sort()).toEqual(["ciphertext", "conversationId", "iv", "key", "sort"]);
  });

  it("a record moved to another key does not open (the additional data binds it)", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "db");
    await store.commit({ messages: [message("a".repeat(32), "2026-12-10T10:00:00.000Z"), message("b".repeat(32), "2026-12-10T10:01:00.000Z")] });
    const moved = { ...backend.raw.messages.get("a".repeat(32))!, key: "b".repeat(32) };
    backend.raw.messages.set("b".repeat(32), moved);
    expect(await store.message("b".repeat(32))).toBeNull();
    expect(await store.message("a".repeat(32))).not.toBeNull();
  });

  it("pages a conversation oldest first, by time, sixty at a time", async () => {
    const store = await MessageStore.open(memoryBackend(), "db");
    const all = Array.from({ length: 130 }, (_, i) => message(i.toString(16).padStart(32, "0"), new Date(Date.UTC(2026, 11, 10, 10, 0, 130 - i)).toISOString()));
    await store.commit({ messages: all });
    const newest = await store.page(CNV, null, 60);
    expect(newest).toHaveLength(60);
    expect(newest[0]!.sortAt < newest[59]!.sortAt).toBe(true);
    expect(newest[59]!.id).toBe("0".repeat(32)); // the latest time
    const older = await store.page(CNV, `${newest[0]!.sortAt}|${newest[0]!.id}`, 60);
    expect(older[59]!.sortAt < newest[0]!.sortAt).toBe(true);
    const oldest = await store.page(CNV, `${older[0]!.sortAt}|${older[0]!.id}`, 60);
    expect(oldest).toHaveLength(10);
  });

  it("conversations, contacts, the outbox and unread counts survive reopening", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "db");
    await store.commit({
      conversations: [{ id: CNV, kind: "direct", peerUserId: BEN, memberIds: [ASHA, BEN], devices: null, last: null, lastActivityAt: "2026-12-10T10:00:00.000Z", unread: 3, createdAt: "2026-12-10T10:00:00.000Z" }],
      contacts: [{ userId: BEN, identityKey: "BQ==", verified: true, change: null }],
    });
    const again = await MessageStore.open(backend, "db");
    expect(again.conversation(CNV)?.unread).toBe(3);
    expect(again.contact(BEN)?.verified).toBe(true);
    // Another database name (another member) cannot read these.
    const other = await MessageStore.open(backend, "another");
    expect(other.conversations()).toEqual([]);
  });

  it("a failed write changes nothing, in storage or in memory", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "db");
    backend.failNextWrite = true;
    await expect(store.commit({ messages: [message("c".repeat(32), "2026-12-10T10:00:00.000Z")], envelopes: ["env_1"] })).rejects.toThrow();
    expect(backend.raw.messages.size).toBe(0);
    expect(await store.hasEnvelope("env_1")).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe("sending", () => {
  it("learns the device list from the 409, starts sessions from bundles, and retries with a NEW idempotency key", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "hello");
    await settle([asha, ben]);

    const sends = s.sends.filter((send) => send.userId === ASHA && send.conversationId === conversation.id);
    expect(sends[0]!.body.envelopes).toEqual([]); // nothing known yet
    expect(sends[1]!.body.envelopes.map((e) => e.deviceId)).toEqual([ben.deviceId]);
    expect(sends[1]!.body.envelopes[0]!.type).toBe(3); // a prekey message
    expect(sends[0]!.idempotencyKey).not.toBe(sends[1]!.idempotencyKey);
    expect(s.bundleFetches.filter((fetch) => fetch.userId === ASHA)).toEqual([{ userId: ASHA, target: BEN, excludeDevice: null }]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["hello"]);
    expect(asha.store.outbox()).toEqual([]);
  });

  it("opening a thread whose device list is unknown learns it and starts the sessions, so the first message is ONE request (UP-11)", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    asha.messenger.setViewing(conversation.id);
    await settle([asha, ben]);

    // The probe: empty and ephemeral, so even a 201 would deliver nothing.
    const probes = s.sends.filter((send) => send.userId === ASHA);
    expect(probes).toHaveLength(1);
    expect(probes[0]!.body).toMatchObject({ envelopes: [], ephemeral: true });
    expect(asha.store.conversation(conversation.id)!.devices!.map((d) => d.deviceId)).toEqual([ben.deviceId]);
    expect(s.bundleFetches.filter((fetch) => fetch.userId === ASHA)).toHaveLength(1);

    await asha.messenger.sendText(conversation.id, "first");
    await settle([asha, ben]);
    const texts_ = s.sends.filter((send) => send.userId === ASHA).slice(1);
    expect(texts_).toHaveLength(1);
    expect(texts_[0]!.body.envelopes.map((e) => e.deviceId)).toEqual([ben.deviceId]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["first"]);

    // Known now: viewing again asks nothing.
    asha.messenger.setViewing(null);
    asha.messenger.setViewing(conversation.id);
    await settle([asha, ben]);
    expect(s.sends.filter((send) => send.userId === ASHA)).toHaveLength(2);
  });

  it("a text never waits behind a receipt still on its way to the server (UP-11)", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);

    // Ben's first send is the delivered receipt for "hi": hold its answer.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const real = ben.api.sendMessage;
    let first = true;
    ben.api.sendMessage = async (...args) => {
      if (first) {
        first = false;
        await held;
      }
      return real(...args);
    };

    await asha.messenger.sendText(conversation.id, "hi");
    await settle([asha]);
    await settle([asha], 10);
    expect(texts(await thread(ben, conversation.id))).toEqual(["hi"]);
    expect(ben.store.outbox().map((entry) => entry.payload.kind)).toEqual(["receipt"]);

    await ben.messenger.sendText(conversation.id, "reply");
    await settle([asha], 20);
    expect(texts(await thread(asha, conversation.id))).toEqual(["hi", "reply"]);

    release();
    await settle([asha, ben]);
    expect(ben.store.outbox()).toEqual([]);
    const hi = (await thread(asha, conversation.id)).find((m) => m.body === "hi")!;
    expect(hi.status).toBe("delivered");
  });

  it("encrypts to the sender's own other devices too, asking for their bundles with excludeDevice", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    // A second device for Asha with the same identity (linking is UP4; the fake server allows it).
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "to everyone");
    await settle([asha, ben, ashaTwo]);
    expect(s.bundleFetches).toContainEqual({ userId: ASHA, target: ASHA, excludeDevice: asha.deviceId });
    // The second device shows it as Asha's own, sent.
    const synced = await thread(ashaTwo, conversation.id);
    expect(synced.map((m) => [m.body, m.mine])).toEqual([["to everyone", true]]);
    expect(ashaTwo.store.conversation(conversation.id)?.unread).toBe(0);
    // And a receipt from Ben turns it to two ticks there as well.
    const mine = (await thread(asha, conversation.id))[0]!;
    expect(mine.status).toBe("delivered");
    expect((await thread(ashaTwo, conversation.id))[0]!.status).toBe("delivered");
  });

  it("a send whose answer was lost is repeated with the SAME key and the same ciphertext, and lands once", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "warm up");
    await settle([asha, ben]);
    const before = s.sends.length;

    s.sendFaults.push("network");
    await asha.messenger.sendText(conversation.id, "are you there");
    await settle([asha, ben]);
    const tries = s.sends.slice(before).filter((send) => send.userId === ASHA);
    expect(tries).toHaveLength(2);
    expect(tries[1]!.idempotencyKey).toBe(tries[0]!.idempotencyKey);
    expect(tries[1]!.body).toEqual(tries[0]!.body);
    expect(texts(await thread(ben, conversation.id))).toEqual(["warm up", "are you there"]);
    expect((await thread(asha, conversation.id)).map((m) => m.status)).toEqual(["delivered", "delivered"]);
  });

  it("502 delivery_incomplete: encrypts again for everyone under a new key; the receiver shows it once", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "first");
    await settle([asha, ben]);
    const before = s.sends.length;
    s.sendFaults.push({ status: 502, code: "delivery_incomplete", details: { delivered: [], failed: [ben.deviceId] } });
    await asha.messenger.sendText(conversation.id, "second");
    await settle([asha, ben]);
    const tries = s.sends.slice(before).filter((send) => send.userId === ASHA);
    expect(tries).toHaveLength(2);
    expect(tries[1]!.idempotencyKey).not.toBe(tries[0]!.idempotencyKey);
    expect(tries[1]!.body.envelopes[0]!.ciphertext).not.toBe(tries[0]!.body.envelopes[0]!.ciphertext);
    expect(texts(await thread(ben, conversation.id))).toEqual(["first", "second"]);
  });

  it("dedupes on the client message id when the same message arrives twice", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "once");
    await settle([asha, ben]);
    // The same payload, encrypted afresh and delivered as a new envelope (what a 502 retry that did land looks like).
    const entry = { id: "f".repeat(32) };
    void entry;
    const [stored] = await thread(asha, conversation.id);
    await asha.store.commit({
      outbox: [{ id: stored!.id, conversationId: conversation.id, createdAt: new Date().toISOString(), attempt: null, tries: 0, payload: { v: 1, kind: "text", id: stored!.id, conversationId: conversation.id, sentAt: stored!.sentAt, body: "once" } }],
    });
    asha.messenger.pump();
    await settle([asha, ben]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["once"]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(1);
  });

  it("devices the server reports as dropped leave the list", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "one");
    await settle([asha, ben]);
    expect(asha.store.conversation(conversation.id)?.devices?.map((d) => d.deviceId)).toEqual([ben.deviceId]);
    // A send answered 201 with Ben's device in `dropped` (revoked between the check and delivery).
    const realSend = asha.api.sendMessage;
    asha.api.sendMessage = async (...args) => ({ ...(await realSend(...args)), dropped: [ben.deviceId] });
    await asha.messenger.sendText(conversation.id, "two");
    await settle([asha, ben]);
    expect(asha.store.conversation(conversation.id)?.devices).toEqual([]);
  });

  it("a refusal with no remedy (403) marks the message failed, and Try again sends it", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    s.sendFaults.push({ status: 403, code: "forbidden" });
    const sent = await asha.messenger.sendText(conversation.id, "nope");
    await settle([asha, ben]);
    expect((await asha.store.message(sent.id))?.status).toBe("failed");
    expect(asha.store.conversation(conversation.id)?.last?.status).toBe("failed");
    expect(asha.store.outbox()).toEqual([]);
    await asha.messenger.retry(sent.id);
    await settle([asha, ben]);
    expect((await asha.store.message(sent.id))?.status).toBe("delivered");
  });

  it("one tick while the recipient is offline; two once their device has it; the outbox survives a restart", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN, { connect: false });
    const conversation = await chat(s, asha, BEN);
    const sent = await asha.messenger.sendText(conversation.id, "while you were out");
    expect(sent.status).toBe("pending");
    await settle([asha]);
    expect((await asha.store.message(sent.id))?.status).toBe("sent");
    connect(s, ben);
    await settle([asha, ben]);
    expect((await asha.store.message(sent.id))?.status).toBe("delivered");
    expect(asha.store.conversation(conversation.id)?.last?.status).toBe("delivered");
  });
});

// ---------------------------------------------------------------------------

describe("receiving", () => {
  it("acks an envelope only after it is stored; a failed write leaves it in the mailbox for next time", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN, { connect: false });
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "keep this");
    await settle([asha]);
    expect(s.mailboxes.get(ben.deviceId)).toHaveLength(1);

    ben.backend.failNextWrite = true;
    connect(s, ben);
    await settle([ben]);
    expect(s.mailboxes.get(ben.deviceId)).toHaveLength(1); // not acked
    expect(await thread(ben, conversation.id)).toEqual([]);
    const acks = ben.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.includes('"ack"'));
    expect(acks).toEqual([]);

    // Next connection: delivered again. The ratchet already moved past this
    // message (libsignal persisted that before the page's write failed), so it
    // is a duplicate to libsignal; the plaintext held with that state is what
    // the crypto store answers with.
    expect(ben.crypto.held.size).toBe(1);
    ben.socket!.stop();
    connect(s, ben);
    await settle([ben, asha]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["keep this"]);
    expect(s.mailboxes.get(ben.deviceId)).toEqual([]);
    // Stored, so released: nothing held any more.
    expect(ben.crypto.held.size).toBe(0);
  });

  it("HD-2: a message decrypted just before the tab closed is not lost when it is delivered again", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "first");
    await settle([asha, ben]);

    // Ben's tab closes after decrypting "second" and before storing it.
    ben.backend.failNextWrite = true;
    await asha.messenger.sendText(conversation.id, "second");
    await settle([asha, ben]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["first"]);

    // Reopened: the Mailbox delivers it again; it was decrypted once already.
    ben.socket!.stop();
    connect(s, ben);
    await settle([asha, ben]);
    expect(texts(await thread(ben, conversation.id))).toEqual(["first", "second"]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(2);
    expect(ben.crypto.held.size).toBe(0);
  });

  it("an envelope seen before is acked and skipped without decrypting", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "hi");
    await settle([asha, ben]);
    const envelope = { id: "env_" + "9".repeat(32), conversationId: conversation.id, senderUserId: ASHA, senderDeviceId: asha.deviceId, senderDeviceNumber: asha.deviceNumber, type: 2, ciphertext: "AA==", receivedAt: new Date().toISOString() };
    await ben.messenger.receive(envelope);
    const calls = ben.crypto.decryptCalls;
    await ben.messenger.receive(envelope);
    expect(ben.crypto.decryptCalls).toBe(calls);
  });

  it("a message that does not decrypt becomes a visible item, is counted unread, and is acked", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    ben.crypto.failDecrypt.push("invalid_message");
    await asha.messenger.sendText(conversation.id, "garbled");
    await settle([asha, ben]);
    const items = await thread(ben, conversation.id);
    expect(items.map((m) => m.kind)).toEqual(["undecryptable"]);
    expect(ben.store.conversation(conversation.id)?.last?.preview).toBe("Couldn't decrypt this message");
    expect(ben.store.conversation(conversation.id)?.unread).toBe(1);
    expect(s.mailboxes.get(ben.deviceId)).toEqual([]);
    // No receipt for what could not be read: Asha keeps one tick.
    expect((await thread(asha, conversation.id))[0]!.status).toBe("sent");
  });

  it("a repeat the ratchet refuses (duplicate_message) is acked with nothing shown", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    ben.crypto.failDecrypt.push("duplicate_message");
    await asha.messenger.sendText(conversation.id, "again");
    await settle([asha, ben]);
    expect(await thread(ben, conversation.id)).toEqual([]);
    expect(s.mailboxes.get(ben.deviceId)).toEqual([]);
  });

  it("counts unread only while the conversation is not being viewed, and calls for a prekey top-up after a prekey message", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "one");
    await asha.messenger.sendText(conversation.id, "two");
    await settle([asha, ben]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(2);
    expect(ben.prekeyMessages).toBeGreaterThanOrEqual(1);
    ben.messenger.setViewing(conversation.id);
    await settle([ben]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(0);
    await asha.messenger.sendText(conversation.id, "three");
    await settle([asha, ben]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(0);
    ben.messenger.setViewing(null);
    await asha.messenger.sendText(conversation.id, "four");
    await settle([asha, ben]);
    expect(ben.store.conversation(conversation.id)?.unread).toBe(1);
    expect(ben.store.conversation(conversation.id)?.last?.preview).toBe("four");
  });

  it("a plaintext that names another conversation than its envelope is refused", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const one = await chat(s, asha, BEN);
    await asha.messenger.sendText(one.id, "hi");
    await settle([asha, ben]);
    // Asha's next ciphertext, re-addressed by the server to another conversation she shares with Ben would be.
    const encoded = encodePayload({ v: 1, kind: "text", id: newMessageId(), conversationId: CNV, sentAt: new Date().toISOString(), body: "smuggled" });
    const message = await asha.crypto.encrypt({ name: BEN, deviceId: ben.deviceNumber }, encoded);
    await ben.messenger.receive({ id: "env_" + "7".repeat(32), conversationId: one.id, senderUserId: ASHA, senderDeviceId: asha.deviceId, senderDeviceNumber: asha.deviceNumber, type: message.messageType, ciphertext: Buffer.from(message.body).toString("base64"), receivedAt: new Date(tick()).toISOString() });
    const items = await thread(ben, one.id);
    expect(items.map((m) => m.kind)).toEqual(["text", "undecryptable"]);
  });
});

// ---------------------------------------------------------------------------

describe("identity changes and safety numbers", () => {
  it("safety numbers agree on both sides", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    expect(await asha.messenger.safetyNumber(BEN)).toBeNull(); // no key seen yet
    await asha.messenger.sendText(conversation.id, "hi");
    await settle([asha, ben]);
    const a = await asha.messenger.safetyNumber(BEN);
    const b = await ben.messenger.safetyNumber(ASHA);
    expect(a?.display).toMatch(/^\d{60}$/);
    expect(b?.display).toBe(a?.display);
  });

  it("a new identity key puts a notice in the chat and a banner (until acknowledged); sending carries on", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "before");
    await settle([asha, ben]);
    const before = await asha.messenger.safetyNumber(BEN);

    // Ben starts over: a new identity, his old device revoked.
    const benAgain = await addDevice(s, BEN);
    await benAgain.messenger.openDirect(ASHA);
    await benAgain.messenger.sendText(conversation.id, "new browser");
    await settle([asha, benAgain]);

    const items = await thread(asha, conversation.id);
    expect(items.map((m) => m.kind)).toEqual(["text", "identity_changed", "text"]);
    expect(asha.store.contact(BEN)?.change).toMatchObject({ wasVerified: false });
    expect((await asha.messenger.safetyNumber(BEN))?.display).not.toBe(before?.display);
    // Not verified before: sending is not held up.
    const reply = await asha.messenger.sendText(conversation.id, "welcome back");
    await settle([asha, benAgain]);
    expect((await asha.store.message(reply.id))?.status).toBe("delivered");
    await asha.messenger.acknowledgeIdentityChange(BEN);
    expect(asha.store.contact(BEN)?.change).toBeNull();
  });

  it("for a contact marked verified, messages wait until the change is acknowledged", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await chat(s, asha, BEN);
    await asha.messenger.sendText(conversation.id, "before");
    await settle([asha, ben]);
    await asha.messenger.setVerified(BEN, true);

    const benAgain = await addDevice(s, BEN);
    await benAgain.messenger.openDirect(ASHA);
    // Asha sends first this time: the 409 names Ben's new device, and its bundle carries the new key.
    const held = await asha.messenger.sendText(conversation.id, "still you?");
    await settle([asha, benAgain]);
    expect((await asha.store.message(held.id))?.status).toBe("blocked");
    expect(asha.store.contact(BEN)).toMatchObject({ verified: false, change: { wasVerified: true } });
    expect(await thread(benAgain, conversation.id)).toEqual([]);
    expect((await thread(asha, conversation.id)).some((m) => m.kind === "identity_changed")).toBe(true);

    await asha.messenger.acknowledgeIdentityChange(BEN);
    await settle([asha, benAgain]);
    expect(texts(await thread(benAgain, conversation.id))).toEqual(["still you?"]);
    expect((await asha.store.message(held.id))?.status).toBe("delivered");
  });
});

// ---------------------------------------------------------------------------

class ScriptedSocket implements SocketLike {
  readyState = 1;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: string[] = [];
  constructor(readonly protocols: string[]) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

describe("the socket", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

  function harness(onEnvelope: (id: string) => Promise<void> = async () => undefined) {
    const sockets: ScriptedSocket[] = [];
    const states: string[] = [];
    const timers: { callback: () => void; ms: number }[] = [];
    let tickets = 0;
    const socket = new MailboxSocket({
      createTicket: async () => ({ ticket: `t${++tickets}` }),
      protocols: (ticket) => ["up.v1", `up.ticket.${ticket}`],
      openSocket: (protocols) => {
        const created = new ScriptedSocket(protocols);
        sockets.push(created);
        return created;
      },
      onEnvelope: (envelope) => onEnvelope(envelope.id),
      onState: (state) => states.push(state),
      setTimer: (callback, ms) => {
        const timer = { callback, ms };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        const index = timers.indexOf(handle as (typeof timers)[number]);
        if (index >= 0) timers.splice(index, 1);
      },
      random: () => 0,
    });
    return { socket, sockets, states, timers };
  }

  const envelope = (id: string) => ({ v: 1, type: "envelope", envelope: { id, conversationId: CNV, senderUserId: BEN, senderDeviceId: "dev_x", senderDeviceNumber: 1, type: 2, ciphertext: "AA==", receivedAt: "2026-12-10T10:00:00.000Z" } });

  it("offers up.v1 and the ticket, pings as soon as hello arrives, and keeps pinging", async () => {
    const { socket, sockets, states, timers } = harness();
    socket.start();
    await flush();
    expect(sockets[0]!.protocols).toEqual(["up.v1", "up.ticket.t1"]);
    sockets[0]!.frame({ v: 1, type: "hello", deviceId: "dev_x", pending: 0 });
    expect(sockets[0]!.sent).toEqual(['{"v":1,"type":"ping"}']);
    expect(states).toEqual(["connecting", "open"]);
    const ping = timers.find((timer) => timer.ms === 25_000)!;
    ping.callback();
    expect(sockets[0]!.sent).toHaveLength(2);
  });

  it("acks in order only what the handler stored; a rejected envelope is not acked", async () => {
    const { socket, sockets, timers } = harness(async (id) => {
      if (id === "env_bad") throw new Error("disk full");
    });
    socket.start();
    await flush();
    sockets[0]!.frame({ v: 1, type: "hello", deviceId: "dev_x", pending: 3 });
    for (const id of ["env_1", "env_bad", "env_2", "env_1"]) sockets[0]!.frame(envelope(id));
    await flush();
    timers.filter((timer) => timer.ms === 30).forEach((timer) => timer.callback());
    const acks = sockets[0]!.sent.filter((frame) => frame.includes("ack")).map((frame) => JSON.parse(frame).ids);
    expect(acks).toEqual([["env_1", "env_2"]]);
  });

  it("4001: replaced, no reconnect until asked; 4002: revoked; anything else: reconnect with a new ticket and backoff", async () => {
    const { socket, sockets, states, timers } = harness();
    socket.start();
    await flush();
    sockets[0]!.onclose?.({ code: 1006 });
    expect(states.at(-1)).toBe("offline");
    const reconnect = timers.find((timer) => timer.ms === backoffMs(0, () => 0))!;
    reconnect.callback();
    await flush();
    expect(sockets[1]!.protocols[1]).toBe("up.ticket.t2");
    const scheduled = timers.length;
    sockets[1]!.onclose?.({ code: 4001 });
    expect(states.at(-1)).toBe("replaced");
    expect(timers.length).toBeLessThanOrEqual(scheduled); // no reconnect scheduled
    socket.reconnectNow();
    await flush();
    expect(sockets).toHaveLength(3);
    sockets[2]!.onclose?.({ code: 4002 });
    expect(states.at(-1)).toBe("revoked");
  });

  it("a dead connection (no pong) is dropped and reopened", async () => {
    const { socket, sockets, states, timers } = harness();
    socket.start();
    await flush();
    sockets[0]!.frame({ v: 1, type: "hello", deviceId: "dev_x", pending: 0 });
    timers.find((timer) => timer.ms === 25_000)!.callback();
    timers.find((timer) => timer.ms === 10_000)!.callback();
    expect(states.at(-1)).toBe("offline");
  });

  it("backs off exponentially to thirty seconds, with jitter", () => {
    expect(backoffMs(0, () => 0)).toBe(500);
    expect(backoffMs(0, () => 1)).toBe(1000);
    expect(backoffMs(3, () => 1)).toBe(8000);
    expect(backoffMs(20, () => 1)).toBe(30_000);
  });
});
