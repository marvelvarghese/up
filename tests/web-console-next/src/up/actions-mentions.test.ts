import { editMessage } from "@web-console-next/lib/up/actions/edit";
import { bodyParts, findMentions, markMentions, mentionsUser } from "@web-console-next/lib/up/actions/mentions";
import { WireError, decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, tick } from "./chat-harness";

const BENJI = "usr_000000000000000000000000000000b2";

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
  s.now = () => new Date(tick());
  return s;
}

afterEach(() => {
  stopAll();
});

const members = [
  { userId: BEN, name: "Ben" },
  { userId: BENJI, name: "Ben Okafor" },
  { userId: CHIARA, name: "Chiara Bianchi" },
];

describe("AC-6: finding mentions in what was typed", () => {
  it("finds each @Name, the longest name first, whatever its case", () => {
    const text = "@ben okafor and @Ben, ask @Chiara Bianchi";
    expect(findMentions(text, members)).toEqual({
      mentions: [BENJI, BEN, CHIARA],
      mentionSpans: [
        [0, 0, 11],
        [1, 16, 4],
        [2, 26, 15],
      ],
    });
  });

  it("names a member once however often they are mentioned", () => {
    expect(findMentions("@Ben @Ben", members)).toEqual({ mentions: [BEN], mentionSpans: [[0, 0, 4], [0, 5, 4]] });
  });

  it("does not take part of a word, an address, or a name nobody has for a mention", () => {
    expect(findMentions("@Benedict is not here", members)).toEqual({});
    expect(findMentions("write to ben@Ben.example", members)).toEqual({});
    expect(findMentions("@Dana and @ nobody", members)).toEqual({});
    expect(findMentions("no at sign, Ben", members)).toEqual({});
    expect(findMentions("@Ben", [])).toEqual({});
    // Punctuation and brackets around a name are fine.
    expect(findMentions("(@Ben)!", members)).toEqual({ mentions: [BEN], mentionSpans: [[0, 1, 4]] });
  });
});

describe("AC-6 wire: mentions on a text", () => {
  const text: TextPayload = {
    v: 1,
    kind: "text",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    body: "@Ben Okafor bring the nets",
    mentions: [BEN],
    mentionSpans: [[0, 0, 11]],
  };

  it("round-trips, and an older message without them is unchanged", () => {
    expect(decodePayload(encodePayload(text))).toEqual(text);
    const plain = { ...text };
    delete plain.mentions;
    delete plain.mentionSpans;
    expect(decodePayload(encodePayload(plain))).toEqual(plain);
    // The ids alone (no spans) still say who is mentioned.
    const idsOnly = { ...text };
    delete idsOnly.mentionSpans;
    expect(decodePayload(encodePayload(idsOnly))).toEqual(idsOnly);
  });

  it("refuses ids or spans that do not fit the message", () => {
    const bad = (patch: Record<string, unknown>) => () => decodePayload(encodePayload({ ...text, ...patch } as unknown as TextPayload));
    expect(bad({ mentions: "usr_1" })).toThrow(WireError);
    expect(bad({ mentions: [BEN, BEN] })).toThrow(WireError);
    expect(bad({ mentions: [""] })).toThrow(WireError);
    expect(bad({ mentions: Array.from({ length: 51 }, (_, i) => `usr_${i}`) })).toThrow(WireError);
    expect(bad({ mentionSpans: [[1, 0, 4]] })).toThrow(WireError); // no such mention
    expect(bad({ mentionSpans: [[0, 20, 40]] })).toThrow(WireError); // past the end of the body
    expect(bad({ mentionSpans: [[0, 0, 5], [0, 3, 4]] })).toThrow(WireError); // overlapping
    expect(bad({ mentionSpans: [[0, 0, 0]] })).toThrow(WireError);
    expect(bad({ mentionSpans: [[0, -1, 4]] })).toThrow(WireError);
    expect(bad({ mentionSpans: [[0, 0]] })).toThrow(WireError);
  });
});

describe("AC-6: drawing a mention with the member's current name", () => {
  const message = { mentions: [BEN, CHIARA], mentionSpans: [[0, 4, 4], [1, 13, 7]] as [number, number, number][] };
  const body = "Hey @Ben and @Chiara!";

  it("replaces each span with the name as it is now, and leaves the rest alone", () => {
    const names = (id: string) => (id === BEN ? "Benedict O." : id === CHIARA ? "Chiara" : null);
    expect(bodyParts(body, message, names)).toEqual([
      { text: "Hey " },
      { text: "@Benedict O.", userId: BEN },
      { text: " and " },
      { text: "@Chiara", userId: CHIARA },
      { text: "!" },
    ]);
  });

  it("keeps what was typed for someone who is no longer known, and ignores a span that does not sit on an @", () => {
    expect(bodyParts(body, message, () => null)).toEqual([{ text: "Hey " }, { text: "@Ben", userId: BEN }, { text: " and " }, { text: "@Chiara", userId: CHIARA }, { text: "!" }]);
    expect(bodyParts(body, { mentions: [BEN], mentionSpans: [[0, 0, 3]] }, () => "X")).toEqual([{ text: body }]);
    expect(bodyParts(body, {}, () => "X")).toEqual([{ text: body }]);
  });
});

describe("AC-6: mentions through the messenger", () => {
  it("the mentioned member's chat is marked until they read it, muted or not; nobody else's is; the request names ids only", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    // Ben has muted the group.
    await ben.messenger.setMuted(group.id, true);

    const text = "@Ben Okafor bring the nets";
    const extras = findMentions(text, [{ userId: BEN, name: "Ben Okafor" }, { userId: CHIARA, name: "Chiara Bianchi" }]);
    const sendsBefore = s.sends.length;
    const sent = await asha.messenger.sendText(group.id, text, { extras });
    await settle(all);

    // Inside the encrypted message: who is mentioned, and where.
    const onBen = (await ben.store.message(sent.id))!;
    expect(onBen.mentions).toEqual([BEN]);
    expect(onBen.mentionSpans).toEqual([[0, 0, 11]]);
    expect(mentionsUser(onBen, BEN)).toBe(true);
    expect(mentionsUser((await chiara.store.message(sent.id))!, CHIARA)).toBe(false);
    // Ben's row is marked although the chat is muted; Chiara's and Asha's are not.
    expect(ben.store.conversation(group.id)).toMatchObject({ mentioned: true, mutedUntil: "forever", unread: 1 });
    expect(chiara.store.conversation(group.id)?.mentioned).toBeUndefined();
    expect(asha.store.conversation(group.id)?.mentioned).toBeUndefined();
    // On the send request: the envelope for Ben's device is marked a mention (so his mute lets its wake-up through); Chiara's is not.
    const request = s.sends.slice(sendsBefore).find((send) => send.userId === ASHA && send.body.envelopes.length === 2)!;
    const marked = Object.fromEntries(request.body.envelopes.map((envelope) => [envelope.deviceId, (envelope as { mention?: boolean }).mention === true]));
    expect(marked).toEqual({ [ben.deviceId]: true, [chiara.deviceId]: false });
    // Nothing of the text is outside the ciphertext.
    expect(JSON.stringify({ ...request.body, envelopes: request.body.envelopes.map((envelope) => ({ ...envelope, ciphertext: "" })) })).not.toContain("nets");
    // A message that mentions nobody marks no envelope, and neither does a receipt.
    await asha.messenger.sendText(group.id, "No mention here");
    await settle(all);
    const later = s.sends.slice(sendsBefore + 1).flatMap((send) => send.body.envelopes);
    expect(later.filter((envelope) => "mention" in envelope)).toEqual([]);

    // A sync with the server keeps the mark; reading the chat clears it.
    await ben.messenger.syncConversations();
    expect(ben.store.conversation(group.id)?.mentioned).toBe(true);
    await ben.messenger.markRead(group.id);
    expect(ben.store.conversation(group.id)).toMatchObject({ mentioned: false, unread: 0 });
  });

  it("is not marked when the chat is open as it arrives, nor on the sender's own other device", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ashaTwo, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    ben.messenger.setViewing(group.id);
    await settle(all);

    // Asha mentions Ben, and (oddly) herself.
    const text = "@Ben Okafor and @Asha Rao";
    await asha.messenger.sendText(group.id, text, { extras: findMentions(text, [{ userId: BEN, name: "Ben Okafor" }, { userId: ASHA, name: "Asha Rao" }]) });
    await settle(all);
    expect(ben.store.conversation(group.id)?.mentioned).toBeUndefined();
    expect(ashaTwo.store.conversation(group.id)?.mentioned).toBeUndefined();
    expect(asha.store.conversation(group.id)?.mentioned).toBeUndefined();
  });

  it("an edit keeps the text and drops the marks; a failed mention sent again still mentions", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN] });
    await settle([asha, ben]);
    const names = [{ userId: BEN, name: "Ben Okafor" }];

    s.sendFaults.push({ status: 422, code: "validation_failed" });
    const failed = await asha.messenger.sendText(group.id, "@Ben Okafor one", { extras: findMentions("@Ben Okafor one", names) });
    await settle([asha, ben]);
    expect((await asha.store.message(failed.id))?.status).toBe("failed");
    await asha.messenger.retry(failed.id);
    await settle([asha, ben]);
    expect((await ben.store.message(failed.id))?.mentions).toEqual([BEN]);
    expect(ben.store.conversation(group.id)?.mentioned).toBe(true);

    await editMessage(asha.messenger.actions, group.id, failed.id, "Ben, make it two");
    await settle([asha, ben]);
    for (const device of [asha, ben]) {
      const stored = (await device.store.message(failed.id))!;
      expect(stored.body).toBe("Ben, make it two");
      expect(stored.mentions).toBeUndefined();
      expect(stored.mentionSpans).toBeUndefined();
    }
  });

  it("only the envelopes for a mentioned member's devices are marked, and only for a text", () => {
    const devices = [
      { deviceId: "dev_ben_phone", userId: BEN },
      { deviceId: "dev_ben_laptop", userId: BEN },
      { deviceId: "dev_chiara", userId: CHIARA },
    ];
    const envelopes = devices.map((device) => ({ deviceId: device.deviceId, type: 7, ciphertext: "AA==" }));
    expect(markMentions(envelopes, devices, { kind: "text", mentions: [BEN] })).toEqual([
      { ...envelopes[0], mention: true },
      { ...envelopes[1], mention: true },
      envelopes[2],
    ]);
    expect(markMentions(envelopes, devices, { kind: "text" })).toBe(envelopes);
    expect(markMentions(envelopes, devices, { kind: "text", mentions: [] })).toBe(envelopes);
    expect(markMentions(envelopes, devices, { kind: "receipt", mentions: [BEN] })).toBe(envelopes);
    // A device the list does not know is never marked.
    expect(markMentions([{ deviceId: "dev_unknown", type: 7, ciphertext: "AA==" }], devices, { kind: "text", mentions: [BEN] })).toEqual([
      { deviceId: "dev_unknown", type: 7, ciphertext: "AA==" },
    ]);
  });
});
