import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import {
  RESEND_ANSWERS_PER_CHAT,
  RESEND_REQUESTS_PER_CHAT,
  askToSendAgain,
  canAskAgain,
  resetResendLimits,
} from "@web-console-next/lib/up/actions/resend";
import type { ResendRequestPayload } from "@web-console-next/lib/up/actions/wire";
import { setGroupSettings } from "@web-console-next/lib/up/groups/settings";
import { WireError, decodePayload, encodePayload, newMessageId, type DecodedPayload, type TextPayload, type WirePayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick, type TestDevice } from "./chat-harness";

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
  s.now = () => new Date(tick());
  return s;
}

beforeEach(() => {
  resetResendLimits();
});

afterEach(() => {
  stopAll();
});

const base = { v: 1 as const, id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z" };

/** What the fake crypto sealed in an envelope: the test's way to see who was sent what. Null for a group ciphertext. */
function opened(ciphertext: string): DecodedPayload | null {
  const parsed = JSON.parse(Buffer.from(ciphertext, "base64").toString("utf8")) as { pt?: string; distributionId?: string };
  if (!parsed.pt || parsed.distributionId) return null;
  return decodePayload(new Uint8Array(Buffer.from(parsed.pt, "base64")));
}

/** A message from Asha that Ben's device cannot open. */
async function unreadable(asha: TestDevice, ben: TestDevice, conversationId: string, body: string, all = [asha, ben]) {
  ben.crypto.failDecrypt.push("invalid_message");
  const sent = await asha.messenger.sendText(conversationId, body);
  await settle(all);
  const placeholder = (await thread(ben, conversationId)).filter((message) => message.kind === "undecryptable").at(-1)!;
  expect(placeholder).toBeDefined();
  return { sent, placeholder };
}

async function inject(device: TestDevice, payload: WirePayload): Promise<void> {
  await device.store.commit({
    outbox: [{ id: payload.id, conversationId: payload.conversationId, createdAt: payload.sentAt, payload, attempt: null, tries: 0 }],
  });
  device.messenger.pump();
}

describe("AC-9 wire: asking for a message again", () => {
  it("the request round-trips; one with no target or a time that is not a time is refused", () => {
    const request: ResendRequestPayload = { ...base, kind: "resend-request", to: ASHA, at: "2026-12-23T00:00:01.000Z" };
    expect(decodePayload(encodePayload(request))).toEqual(request);
    const bad = (fields: object) => () => decodePayload(encodePayload({ ...request, ...fields } as unknown as WirePayload));
    expect(bad({ to: "" })).toThrow(WireError);
    expect(bad({ to: 7 })).toThrow(WireError);
    expect(bad({ at: "yesterday" })).toThrow(WireError);
    expect(bad({ at: undefined })).toThrow(WireError);
  });

  it("a text can say which envelope it is sent again for, and the note for everyone else carries nothing", () => {
    const text: TextPayload = { ...base, kind: "text", body: "Again", resentFor: "2026-12-23T00:00:01.000Z" };
    expect(decodePayload(encodePayload(text))).toEqual(text);
    expect(() => decodePayload(encodePayload({ ...text, resentFor: "soon" }))).toThrow(WireError);
    expect(decodePayload(encodePayload({ ...base, kind: "resend-skip" }))).toEqual({ ...base, kind: "resend-skip" });
  });
});

describe("AC-9: a message that would not open is asked for again", () => {
  it("direct chat: the sender sends it again in a fresh session and it takes the placeholder's place", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "First");
    await settle([asha, ben]);
    const { sent, placeholder } = await unreadable(asha, ben, conversation.id, "The gate word is quayside");
    await asha.messenger.sendText(conversation.id, "Third");
    await settle([asha, ben]);
    expect(canAskAgain(placeholder)).toBe(true);
    const unreadBefore = ben.store.conversation(conversation.id)!.unread;
    expect((await asha.store.message(sent.id))!.status).toBe("sent");
    expect((await asha.store.message(sent.id))!.serverAt).toBe(placeholder.sortAt);

    const bundlesBefore = asha.api.calls.filter((call) => call.includes("prekey")).length;
    const sendsBefore = s.sends.length;
    const removed: string[] = [];
    ben.messenger.subscribe((event) => {
      if (event.type === "removed") removed.push(...event.ids);
    });
    expect(await askToSendAgain(ben.messenger.actions, conversation.id, placeholder.id)).toBe("asked");
    // Asked once: the placeholder says so and offers nothing more.
    expect((await ben.store.message(placeholder.id))!.resendRequestedAt).toBeDefined();
    expect(await askToSendAgain(ben.messenger.actions, conversation.id, placeholder.id)).toBeNull();
    await settle([asha, ben]);

    const items = await thread(ben, conversation.id);
    expect(items.map((message) => [message.kind, message.body])).toEqual([
      ["text", "First"],
      ["text", "The gate word is quayside"],
      ["text", "Third"],
    ]);
    const again = items[1]!;
    expect(again.id).toBe(sent.id);
    expect(again.sortAt).toBe(placeholder.sortAt);
    expect(again.mine).toBe(false);
    expect(await ben.store.message(placeholder.id)).toBeFalsy();
    expect(removed).toEqual([placeholder.id]);
    // Counted unread once, as the placeholder; and the list still shows the newest message.
    expect(ben.store.conversation(conversation.id)!.unread).toBe(unreadBefore);
    expect(ben.store.conversation(conversation.id)!.last?.preview).toBe("Third");
    // A fresh session: Asha fetched Ben's prekey bundle again, and Ben got a prekey message.
    expect(asha.api.calls.filter((call) => call.includes("prekey")).length).toBe(bundlesBefore + 1);
    // Asha's own message is where it was, once, and now has its two ticks.
    const ashas = await thread(asha, conversation.id);
    expect(ashas.filter((message) => message.id === sent.id)).toHaveLength(1);
    expect((await asha.store.message(sent.id))!.status).toBe("delivered");
    expect((await asha.store.message(sent.id))!.serverAt).toBe(placeholder.sortAt);
    expect(asha.store.outbox()).toEqual([]);

    // What the server was given: ordinary sends of ciphertext, and the wire never carries the outbox's `resentTo`.
    const texts = s.sends.slice(sendsBefore).flatMap((send) => send.body.envelopes.map((envelope) => opened(envelope.ciphertext)));
    const resent = texts.filter((payload) => payload?.kind === "text");
    expect(resent).toHaveLength(1);
    expect(resent[0]).toMatchObject({ id: sent.id, resentFor: placeholder.sortAt });
    expect(resent[0]).not.toHaveProperty("resentTo");
    expect(JSON.stringify(s.sends.slice(sendsBefore))).not.toContain("quayside");
  });

  it("a sender who no longer has the message, or has deleted it for everyone, sends nothing", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    const one = await unreadable(asha, ben, conversation.id, "Gone from my phone");
    const two = await unreadable(asha, ben, conversation.id, "Taken back");
    await asha.messenger.deleteForMe(conversation.id, one.sent.id);
    expect(await deleteForEveryone(asha.messenger.actions, conversation.id, two.sent.id)).toBe("deleted");
    await settle([asha, ben]);

    const sendsBefore = s.sends.filter((send) => send.userId === ASHA).length;
    expect(await askToSendAgain(ben.messenger.actions, conversation.id, one.placeholder.id)).toBe("asked");
    expect(await askToSendAgain(ben.messenger.actions, conversation.id, two.placeholder.id)).toBe("asked");
    await settle([asha, ben]);
    expect(s.sends.filter((send) => send.userId === ASHA).length).toBe(sendsBefore);
    const items = (await thread(ben, conversation.id)).filter((message) => message.kind === "undecryptable");
    expect(items.map((message) => Boolean(message.resendRequestedAt))).toEqual([true, true]);
  });

  it("is rate-limited per chat on the asking side and on the answering side", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    const placeholders: string[] = [];
    for (let i = 0; i < RESEND_REQUESTS_PER_CHAT + RESEND_ANSWERS_PER_CHAT + 2; i++) {
      placeholders.push((await unreadable(asha, ben, conversation.id, `Note ${i}`)).placeholder.id);
    }
    const ask = (index: number) => askToSendAgain(ben.messenger.actions, conversation.id, placeholders[index]!);
    for (let i = 0; i < RESEND_REQUESTS_PER_CHAT; i++) expect(await ask(i)).toBe("asked");
    expect(await ask(RESEND_REQUESTS_PER_CHAT)).toBe("limited");
    // Refused here: nothing was sent, and the placeholder can still be asked about later.
    expect((await ben.store.message(placeholders[RESEND_REQUESTS_PER_CHAT]!))!.resendRequestedAt).toBeUndefined();
    await settle([asha, ben]);
    const readable = async () => (await thread(ben, conversation.id)).filter((message) => message.kind === "text").length;
    expect(await readable()).toBe(RESEND_REQUESTS_PER_CHAT);

    // A device that ignores its own limit (here: the count is forgotten) is still held by the sender's.
    resetResendLimits("asked");
    expect(await ask(RESEND_REQUESTS_PER_CHAT)).toBe("asked");
    expect(await ask(RESEND_REQUESTS_PER_CHAT + 1)).toBe("asked");
    await settle([asha, ben]);
    expect(await readable()).toBe(RESEND_ANSWERS_PER_CHAT);
  });

  it("a request naming someone else's message, or a time nothing was sent at, is not answered", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conversation.id, "Hello");
    await settle([asha, ben]);
    const at = (await asha.store.message(sent.id))!.serverAt!;
    const request = (fields: Partial<ResendRequestPayload>): ResendRequestPayload => ({
      v: 1, kind: "resend-request", id: newMessageId(), conversationId: conversation.id, sentAt: new Date(tick()).toISOString(), to: ASHA, at, ...fields,
    });
    const before = s.sends.filter((send) => send.userId === ASHA).length;
    await inject(ben, request({ to: BEN }));
    await inject(ben, request({ at: new Date(Date.parse(at) + 60 * 60 * 1000).toISOString() }));
    await settle([asha, ben]);
    expect(s.sends.filter((send) => send.userId === ASHA).length).toBe(before);
    // Asked for by a device that already has it: the copy changes nothing there.
    await inject(ben, request({}));
    await settle([asha, ben]);
    expect((await thread(ben, conversation.id)).map((message) => message.body)).toEqual(["Hello"]);
  });

  it("a member's own other device asks the same way", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const laptop = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const all = [asha, laptop, ben];
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "First");
    await settle(all);
    const { sent, placeholder } = await unreadable(asha, laptop, conversation.id, "Second", all);
    expect(placeholder.mine).toBe(true);
    expect(await askToSendAgain(laptop.messenger.actions, conversation.id, placeholder.id)).toBe("asked");
    await settle(all);
    const items = await thread(laptop, conversation.id);
    expect(items.map((message) => [message.kind, message.body, message.mine])).toEqual([
      ["text", "First", true],
      ["text", "Second", true],
    ]);
    expect(items[1]!.id).toBe(sent.id);
    // Ben had it already: one copy, and nothing new to read.
    expect((await thread(ben, conversation.id)).map((message) => message.body)).toEqual(["First", "Second"]);
  });
});

describe("AC-9 in a group", () => {
  it("only the asking device is sent the message; everyone else gets a note that says nothing; the sender key reaches it again", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    await asha.messenger.sendText(group.id, "First");
    await settle(all);
    const { sent, placeholder } = await unreadable(asha, ben, group.id, "The gate word is lantern", all);
    const chiaraBefore = (await thread(chiara, group.id)).map((message) => message.id);

    const sendsBefore = s.sends.length;
    expect(await askToSendAgain(ben.messenger.actions, group.id, placeholder.id)).toBe("asked");
    await settle(all);

    const again = (await thread(ben, group.id)).find((message) => message.id === sent.id)!;
    expect(again.body).toBe("The gate word is lantern");
    expect(again.sortAt).toBe(placeholder.sortAt);
    expect((await thread(ben, group.id)).some((message) => message.kind === "undecryptable")).toBe(false);
    expect((await thread(chiara, group.id)).map((message) => message.id)).toEqual(chiaraBefore);

    const resend = s.sends.slice(sendsBefore).find((send) => send.userId === ASHA && send.body.envelopes.some((envelope) => opened(envelope.ciphertext)?.kind === "text"))!;
    const byDevice = new Map(resend.body.envelopes.map((envelope) => [envelope.deviceId, opened(envelope.ciphertext)]));
    expect(byDevice.get(ben.deviceId)).toMatchObject({ kind: "text", id: sent.id });
    expect(byDevice.get(chiara.deviceId)).toMatchObject({ kind: "resend-skip" });
    expect(byDevice.size).toBe(2);

    // The next group message opens on Ben's device.
    await asha.messenger.sendText(group.id, "After");
    await settle(all);
    expect((await thread(ben, group.id)).at(-1)!.body).toBe("After");
    expect((await thread(chiara, group.id)).at(-1)!.body).toBe("After");
  });

  it("someone who joined later cannot ask for a message from before", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN] });
    await settle(all);
    const sent = await asha.messenger.sendText(group.id, "Before Chiara");
    await settle(all);
    await asha.messenger.addGroupMembers(group.id, [CHIARA]);
    await settle(all);
    const at = (await asha.store.message(sent.id))!.serverAt!;
    const count = () => s.sends.filter((send) => send.userId === ASHA).length;
    const before = count();
    await inject(chiara, { v: 1, kind: "resend-request", id: newMessageId(), conversationId: group.id, sentAt: new Date(tick()).toISOString(), to: ASHA, at });
    await settle(all);
    expect(count()).toBe(before);
    expect((await thread(chiara, group.id)).some((message) => message.body === "Before Chiara")).toBe(false);
  });

  it("in a group since closed to everyone but admins, an admin's message is sent again and a member's is not", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    await asha.messenger.sendText(group.id, "First");
    await settle(all);
    // Chiara's device cannot open one message from Ben (a member) and one from Asha (the admin).
    const bens = await unreadable(ben, chiara, group.id, "From a member", all);
    const ashas = await unreadable(asha, chiara, group.id, "From the admin", all);
    await setGroupSettings(asha.messenger.groups, group.id, { send: "admins" });
    await settle(all);

    const bensSends = () => s.sends.filter((send) => send.userId === BEN).length;
    const before = bensSends();
    expect(await askToSendAgain(chiara.messenger.actions, group.id, bens.placeholder.id)).toBe("asked");
    expect(await askToSendAgain(chiara.messenger.actions, group.id, ashas.placeholder.id)).toBe("asked");
    await settle(all);
    // Ben's device does not answer: his message, sent again, would be dropped as a post he may not make.
    expect(bensSends()).toBe(before);
    expect((await chiara.store.message(bens.placeholder.id))?.kind).toBe("undecryptable");
    // Asha's is answered and takes its placeholder's place.
    expect((await chiara.store.message(ashas.sent.id))?.body).toBe("From the admin");
    expect(await chiara.store.message(ashas.placeholder.id)).toBeFalsy();
  });
});
