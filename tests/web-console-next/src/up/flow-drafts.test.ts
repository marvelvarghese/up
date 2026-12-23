// up-flow FL-3: text typed and not sent waits in its chat, sealed in the
// message store, and nowhere else.
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, type ConversationRecord } from "@web-console-next/lib/up/message-store";
import { conversationFromServer } from "@web-console-next/lib/up/messenger";
import { portableConversation } from "@web-console-next/lib/up/backup/history";
import { clearedConversation } from "@web-console-next/lib/up/flow/chat-sync";
import { DRAFT_SAVE_DELAY_MS, applyDraft, draftPreview, draftText, hasDraft, withoutDraft } from "@web-console-next/lib/up/flow/drafts";
import { FLOW_STRINGS } from "@web-console-next/lib/up/flow/strings";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { MAX_TEXT_LENGTH } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";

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

describe("FL-3 the draft on a chat's record", () => {
  it("keeps text, forgets empty or blank text, and gives the same record back when nothing changes", () => {
    const empty = record();
    expect(hasDraft(empty)).toBe(false);
    expect(applyDraft(empty, "", "t")).toBe(empty);
    expect(applyDraft(empty, "   \n ", "t")).toBe(empty);

    const drafted = applyDraft(empty, "See you at ", "2026-12-23T11:00:00.000Z");
    expect(drafted.draft).toEqual({ text: "See you at ", updatedAt: "2026-12-23T11:00:00.000Z" });
    expect(draftText(drafted)).toBe("See you at ");
    expect(hasDraft(drafted)).toBe(true);
    expect(applyDraft(drafted, "See you at ", "later")).toBe(drafted);

    const cleared = applyDraft(drafted, "  ", "t");
    expect("draft" in cleared).toBe(false);
    expect(hasDraft(cleared)).toBe(false);
  });

  it("is no longer than a message can be, and previews on one line", () => {
    const long = applyDraft(record(), "x".repeat(MAX_TEXT_LENGTH + 50), "t");
    expect(draftText(long)).toHaveLength(MAX_TEXT_LENGTH);
    expect(draftPreview(applyDraft(record(), "  two\nlines   here ", "t"))).toBe("two lines here");
    expect(FLOW_STRINGS.draftLabel).toBe("Draft:");
    expect(DRAFT_SAVE_DELAY_MS).toBeLessThanOrEqual(500);
  });

  it("lists a chat that has a draft even when it is empty, and keeps its place: a draft does not move it up", () => {
    const options = { query: "", activeId: null, nameOf: () => "x", filter: "all" as const };
    const emptyDirect = record();
    expect(visibleConversations([emptyDirect], options)).toEqual([]);
    const drafted = applyDraft(emptyDirect, "hello", "2099-01-01T00:00:00.000Z");
    expect(visibleConversations([drafted], options).map((c) => c.id)).toEqual([drafted.id]);

    const newer = record({ id: "cnv_ffffffffffffffffffffffffffffffff", last: { id: "m", kind: "text", preview: "hi", mine: false, at: "2026-12-23T12:00:00.000Z" }, lastActivityAt: "2026-12-23T12:00:00.000Z" });
    expect(visibleConversations([drafted, newer], options).map((c) => c.id)).toEqual([newer.id, drafted.id]);
    expect(drafted.lastActivityAt).toBe(emptyDirect.lastActivityAt);
  });

  it("stays behind: a backup does not carry it; Delete chat drops it; a merge from the server keeps it", () => {
    const drafted = applyDraft(record({ kind: "group", peerUserId: null }), "not yet", "t");
    expect("draft" in portableConversation(drafted)).toBe(false);
    expect("draft" in withoutDraft(drafted)).toBe(false);
    expect("draft" in clearedConversation(drafted, "2026-12-23T12:00:00.000Z")).toBe(false);
    const merged = conversationFromServer(
      { id: drafted.id, kind: "group", createdBy: ASHA, createdAt: drafted.createdAt, members: [ASHA, BEN].map((userId) => ({ userId, role: "member" as const, joinedAt: drafted.createdAt })) },
      ASHA,
      drafted,
    );
    expect(draftText(merged)).toBe("not yet");
  });
});

describe("FL-3 the draft in the store", () => {
  async function setUp() {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const laptop = await addDevice(server, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(server, BEN);
    const conversation = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conversation.id, "First");
    await settle([asha, laptop, ben]);
    return { server, asha, laptop, ben, all: [asha, laptop, ben], id: conversation.id };
  }

  it("survives the store being closed and opened again (a reload, a restart), sealed like the rest", async () => {
    const { asha, id } = await setUp();
    let events = 0;
    asha.messenger.subscribe((event) => {
      if (event.type === "conversations") events += 1;
    });
    await asha.messenger.setDraft(id, "Half a thou");
    expect(events).toBe(1);
    // The same text again writes nothing and tells nobody.
    await asha.messenger.setDraft(id, "Half a thou");
    expect(events).toBe(1);

    const reopened = await MessageStore.open(asha.backend, `test.${ASHA}.${asha.deviceId}`);
    expect(draftText(reopened.conversation(id))).toBe("Half a thou");
    // On disk it is ciphertext: the text is in no stored record as it stands.
    const stored = await asha.backend.getAll("conversations");
    const needle = Buffer.from("Half a thou");
    for (const sealed of stored) expect(Buffer.from(new Uint8Array(sealed.ciphertext)).includes(needle)).toBe(false);
  });

  it("goes nowhere: no request, no envelope, and the member's other device and the other member never see it", async () => {
    const { server, asha, laptop, ben, all, id } = await setUp();
    const sends = server.sends.length;
    const calls = asha.api.calls.length;
    await asha.messenger.setDraft(id, "For my eyes only");
    await settle(all);
    expect(server.sends.length).toBe(sends);
    expect(asha.api.calls.length).toBe(calls);
    expect(asha.store.outbox()).toEqual([]);
    expect(hasDraft(laptop.store.conversation(id)!)).toBe(false);
    expect(hasDraft(ben.store.conversation(id)!)).toBe(false);
  });

  it("clearing the text removes it; so does deleting the chat; and a draft for a chat that is not there is ignored", async () => {
    const { asha, all, id } = await setUp();
    await asha.messenger.setDraft(id, "Draft one");
    await asha.messenger.setDraft(id, "");
    expect(hasDraft(asha.store.conversation(id)!)).toBe(false);

    await asha.messenger.setDraft(id, "Draft two");
    await asha.messenger.deleteChat(id);
    await settle(all);
    expect(hasDraft(asha.store.conversation(id)!)).toBe(false);
    expect(await thread(asha, id)).toEqual([]);

    await expect(asha.messenger.setDraft("cnv_00000000000000000000000000000000", "x")).resolves.toBeUndefined();
  });

  it("is in the message database and nowhere else, so the panic wipe, which deletes that database, takes it", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "test.wipe");
    await store.commit({ conversations: [applyDraft(record(), "Gone with the wipe", "t")] });
    expect(draftText((await MessageStore.open(backend, "test.wipe")).conversation(record().id))).toBe("Gone with the wipe");
    await store.destroy();
    expect((await MessageStore.open(backend, "test.wipe")).conversations()).toEqual([]);
  });
});
