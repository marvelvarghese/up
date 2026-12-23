// up-groups GR-4: answering a Status. A reply and a quick reaction are
// ordinary encrypted messages in the direct chat with the poster, quoting
// the Status; a reaction also shows on the poster's viewer list.
import {
  MAX_STATUS_EXCERPT_LENGTH,
  STATUS_REACTIONS,
  answerStatus,
  statusReactionChange,
  statusReplyFor,
  type StatusReply,
} from "@web-console-next/lib/up/groups/status-reply";
import type { StatusRecord } from "@web-console-next/lib/up/message-store";
import type { StatusContent } from "@web-console-next/lib/up/status";
import { WireError, decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick } from "./chat-harness";

const STS = "sts_" + "a".repeat(32);
const TEXT: StatusContent = { type: "text", text: "Sailing at six. Who's in?", background: "#0f766e" };

function server(): FakeUpServer {
  const created = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
  created.now = () => new Date(tick());
  return created;
}

function ownRecord(id = STS): StatusRecord {
  return {
    id,
    authorUserId: ASHA,
    key: Buffer.alloc(32, 7).toString("base64"),
    expiresAt: new Date(tick() + 86_400_000).toISOString(),
    receivedAt: new Date(tick()).toISOString(),
    seen: true,
    viewSent: true,
    viewers: [],
  };
}

afterEach(() => stopAll());

describe("GR-4 wire: a text that answers a Status", () => {
  const base: TextPayload = {
    v: 1,
    kind: "text",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    body: "Count me in",
  };

  it("round-trips a reply and a reaction, and reads a text without the field as before", () => {
    const reply: TextPayload = { ...base, statusReply: { statusId: STS, kind: "text", excerpt: "Sailing at six" } };
    expect(decodePayload(encodePayload(reply))).toEqual(reply);
    const reaction: TextPayload = { ...base, body: "❤️", statusReply: { statusId: STS, kind: "image", excerpt: "", reaction: true } };
    expect(decodePayload(encodePayload(reaction))).toEqual(reaction);
    expect(decodePayload(encodePayload(base))).toEqual(base);
  });

  it("refuses a malformed one", () => {
    const bad: unknown[] = [
      "sts",
      { statusId: "nope", kind: "text", excerpt: "" },
      { statusId: STS, kind: "video", excerpt: "" },
      { statusId: STS, kind: "text", excerpt: "x".repeat(MAX_STATUS_EXCERPT_LENGTH + 1) },
      { statusId: STS, kind: "text" },
      { statusId: STS, kind: "text", excerpt: "", reaction: "yes" },
    ];
    for (const statusReply of bad) expect(() => decodePayload(encodePayload({ ...base, statusReply } as never))).toThrow(WireError);
  });

  it("quotes the text, the caption, or nothing for a bare picture, cut to the limit", () => {
    expect(statusReplyFor(STS, TEXT)).toEqual({ statusId: STS, kind: "text", excerpt: "Sailing at six. Who's in?" });
    const image = { type: "image", mime: "image/webp", data: "AA==", width: 1, height: 1 } as StatusContent;
    expect(statusReplyFor(STS, image, true)).toEqual({ statusId: STS, kind: "image", excerpt: "", reaction: true });
    expect(statusReplyFor(STS, { ...image, caption: "The  harbour\nthis morning" } as StatusContent).excerpt).toBe("The harbour this morning");
    expect(statusReplyFor(STS, { ...TEXT, text: "x".repeat(500) }).excerpt).toHaveLength(MAX_STATUS_EXCERPT_LENGTH);
  });
});

describe("GR-4 answering a Status", () => {
  it("arrives in the direct chat with the poster, quoting the Status, on both sides", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await asha.messenger.shareStatus(ownRecord(), [BEN]);
    await settle([asha, ben]);
    await ben.messenger.markStatusSeen(STS);

    const sent = await answerStatus(ben.messenger, { authorUserId: ASHA, statusId: STS, content: TEXT }, { text: "  Count me in  " });
    await settle([asha, ben]);

    const direct = asha.store.directConversationWith(BEN)!;
    expect(sent.conversationId).toBe(direct.id);
    const quote: StatusReply = { statusId: STS, kind: "text", excerpt: "Sailing at six. Who's in?" };
    for (const device of [asha, ben]) {
      const message = (await thread(device, direct.id)).find((m) => m.id === sent.id)!;
      expect(message).toMatchObject({ kind: "text", body: "Count me in", statusReply: quote });
    }
    // It is a message like any other for the poster: unread, in the chat list, with the reply as its preview.
    expect(asha.store.conversation(direct.id)).toMatchObject({ unread: 1, last: { preview: "Count me in" } });
    // A written reply is not a reaction: the viewer list has the view and no emoji.
    expect(asha.store.status(STS)?.viewers).toEqual([{ userId: BEN, at: expect.any(String) }]);
    // The server saw a direct message and nothing about a Status.
    expect(JSON.stringify(s.sends.at(-1)?.body.envelopes.map((e) => Object.keys(e)))).not.toContain("status");
  });

  it("shows a quick reaction in the chat and on the poster's viewer list, where a newer one replaces it", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ashaTwo, ben, chiara];
    await asha.messenger.shareStatus(ownRecord(), [BEN, CHIARA]);
    await settle(all);
    await ben.messenger.markStatusSeen(STS);
    await settle(all);
    const viewedAt = asha.store.status(STS)!.viewers[0]!.at;

    const target = { authorUserId: ASHA, statusId: STS, content: TEXT };
    const first = await answerStatus(ben.messenger, target, { reaction: STATUS_REACTIONS[0] });
    await answerStatus(chiara.messenger, target, { reaction: "😂" });
    await settle(all);
    expect((await thread(asha, first.conversationId)).find((m) => m.id === first.id)).toMatchObject({
      body: "❤️",
      statusReply: { statusId: STS, kind: "text", excerpt: "Sailing at six. Who's in?", reaction: true },
    });
    // Ben had viewed it: his row keeps its time and gains the emoji. Chiara had not: her reaction is her row.
    expect(asha.store.status(STS)?.viewers).toEqual([
      { userId: BEN, at: viewedAt, reaction: "❤️" },
      { userId: CHIARA, at: expect.any(String), reaction: "😂" },
    ]);
    // Asha's other device shows the same.
    expect(ashaTwo.store.status(STS)?.viewers.map((v) => [v.userId, v.reaction])).toEqual([
      [BEN, "❤️"],
      [CHIARA, "😂"],
    ]);

    await answerStatus(ben.messenger, target, { reaction: "👍" });
    await settle(all);
    expect(asha.store.status(STS)?.viewers.find((v) => v.userId === BEN)).toEqual({ userId: BEN, at: viewedAt, reaction: "👍" });
    // The reactor's own record of the item is untouched.
    expect(ben.store.status(STS)?.viewers).toEqual([]);
  });

  it("records a reaction only for a live item of one's own, from someone else, in a direct chat", () => {
    const record = ownRecord();
    const reply: StatusReply = { statusId: STS, kind: "text", excerpt: "", reaction: true };
    const from = { senderUserId: BEN, fromSelf: false, direct: true, emoji: "❤️", at: "2026-12-23T10:00:00.000Z", selfId: ASHA };
    expect(statusReactionChange(record, reply, from)?.viewers).toEqual([{ userId: BEN, at: from.at, reaction: "❤️" }]);
    expect(statusReactionChange(null, reply, from)).toBeNull(); // expired or deleted
    expect(statusReactionChange(record, { ...reply, reaction: undefined } as never, from)).toBeNull(); // a written reply
    expect(statusReactionChange(record, undefined, from)).toBeNull();
    expect(statusReactionChange(record, reply, { ...from, direct: false })).toBeNull(); // sent into a group
    expect(statusReactionChange(record, reply, { ...from, fromSelf: true })).toBeNull();
    expect(statusReactionChange({ ...record, authorUserId: CHIARA }, reply, from)).toBeNull(); // someone else's item
    // A modified client's "emoji" is cut to a few characters.
    expect(statusReactionChange(record, reply, { ...from, emoji: "x".repeat(500) })?.viewers[0]?.reaction).toHaveLength(8);
  });

  it("needs something to say", async () => {
    const s = server();
    const ben = await addDevice(s, BEN);
    await expect(answerStatus(ben.messenger, { authorUserId: ASHA, statusId: STS, content: TEXT }, { text: "   " })).rejects.toThrow(/text/);
  });
});
