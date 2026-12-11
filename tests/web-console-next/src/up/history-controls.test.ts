import {
  MAX_DISAPPEARING_SECONDS,
  WireError,
  decodePayload,
  encodePayload,
  type DisappearingPayload,
  type TextPayload,
} from "@web-console-next/lib/up/wire";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread } from "./chat-harness";

function threePeopleServer(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
}

afterEach(() => {
  stopAll();
});

describe("UP-18 wire payloads: disappearing messages", () => {
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-11T00:00:00.000Z",
  };

  it("round-trips disappearing payloads and text expiresInSeconds", () => {
    const on: DisappearingPayload = { ...base, kind: "disappearing", expiresInSeconds: 86_400 };
    const off: DisappearingPayload = { ...base, kind: "disappearing", expiresInSeconds: 0 };
    expect(decodePayload(encodePayload(on))).toEqual(on);
    expect(decodePayload(encodePayload(off))).toEqual(off);

    const timedText: TextPayload = { ...base, kind: "text", body: "Self-destruct", expiresInSeconds: 30 };
    expect(decodePayload(encodePayload(timedText))).toEqual(timedText);

    expect(() =>
      decodePayload(encodePayload({ ...on, expiresInSeconds: MAX_DISAPPEARING_SECONDS + 1 })),
    ).toThrow(WireError);
    expect(() => decodePayload(encodePayload({ ...timedText, expiresInSeconds: 0 }))).toThrow(WireError);
  });
});

describe("UP-18 end-to-end: local search, pin, mute, archive, disappearing messages", () => {
  it("finds a week-old message via local search with zero server requests", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(conv.id, "Bring the sourdough starter on Sunday");
    await settle([asha, ben]);

    // Simulate searching 7 days later with zero server requests
    const sevenDaysLater = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const sendsBefore = server.sends.length;
    const hits = await ben.store.searchMessages("SOURDOUGH", 50, sevenDaysLater);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.body).toContain("sourdough starter");
    expect(server.sends.length).toBe(sendsBefore);
  });

  it("pins chats to the top, toggles mute, and moves archived chats to Archived", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    await settle([asha, ben, chiara]);

    const convBen = await asha.messenger.openDirect(BEN);
    await asha.messenger.sendText(convBen.id, "Older message to Ben");
    await new Promise((r) => setTimeout(r, 15));

    const convChiara = await asha.messenger.openDirect(CHIARA);
    await asha.messenger.sendText(convChiara.id, "Newer message to Chiara");
    await settle([asha, ben, chiara]);

    const nameOf = (c: { peerUserId: string | null }) => (c.peerUserId === BEN ? "Ben" : "Chiara");

    // Before pinning: Chiara (newer) is first
    let mainList = visibleConversations(asha.store.conversations(), {
      filter: "all",
      query: "",
      activeId: null,
      nameOf,
    });
    expect(mainList.map((c) => c.id)).toEqual([convChiara.id, convBen.id]);

    // Pin Ben -> Ben stays on top despite older activity
    await asha.messenger.setPinned(convBen.id, true);
    mainList = visibleConversations(asha.store.conversations(), {
      filter: "all",
      query: "",
      activeId: null,
      nameOf,
    });
    expect(mainList.map((c) => c.id)).toEqual([convBen.id, convChiara.id]);

    // Mute Chiara
    await asha.messenger.setMuted(convChiara.id, true);
    expect(asha.store.conversation(convChiara.id)?.mutedUntil).toBe("forever");
    await asha.messenger.setMuted(convChiara.id, false);
    expect(asha.store.conversation(convChiara.id)?.mutedUntil).toBeNull();

    // Archive Ben -> disappears from main list, appears in Archived
    await asha.messenger.setArchived(convBen.id, true);
    mainList = visibleConversations(asha.store.conversations(), {
      filter: "all",
      query: "",
      activeId: null,
      nameOf,
    });
    expect(mainList.map((c) => c.id)).toEqual([convChiara.id]);

    const archivedList = visibleConversations(asha.store.conversations(), {
      filter: "all",
      query: "",
      activeId: null,
      nameOf,
      showArchived: true,
    });
    expect(archivedList.map((c) => c.id)).toEqual([convBen.id]);
  });

  it("syncs disappearing timer across devices and deletes expired messages on both sides", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);

    const conv = await asha.messenger.openDirect(BEN);
    await asha.messenger.setDisappearing(conv.id, 30);
    await settle([asha, ben]);

    expect(asha.store.conversation(conv.id)?.disappearingSeconds).toBe(30);
    expect(ben.store.conversation(conv.id)?.disappearingSeconds).toBe(30);

    const secret = await asha.messenger.sendText(conv.id, "Vanish in thirty seconds");
    await settle([asha, ben]);

    expect((await thread(asha, conv.id)).some((m) => m.id === secret.id)).toBe(true);
    expect((await thread(ben, conv.id)).some((m) => m.id === secret.id)).toBe(true);
    expect((await ben.store.message(secret.id))?.expiresAt).toBeDefined();

    // Prune after 31s on both devices -> self-destructs on both sides
    const afterExpiry = new Date(Date.now() + 31_000).toISOString();
    await asha.store.pruneExpiredMessages(afterExpiry);
    await ben.store.pruneExpiredMessages(afterExpiry);

    expect(await asha.store.message(secret.id)).toBeNull();
    expect(await ben.store.message(secret.id)).toBeNull();
    expect(await ben.messenger.searchLocalMessages("Vanish")).toHaveLength(0);
  });
});
