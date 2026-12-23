/**
 * up-safety SF-1: blocking a person, on the device.
 *
 * The server leaves a blocked person's direct messages out of the blocker's
 * Mailboxes (tests/messaging-worker/src/blocks.test.ts). These tests are the
 * device's half: it keeps who is blocked in its sealed store, drops their
 * direct messages even on a road that never asks the server, shares no
 * Status with them, and follows the server's list across devices.
 */
import type { BlockedPerson } from "@saas/contracts/messaging";
import { blockPerson, syncBlocks, unblockPerson, type BlockApi } from "@web-console-next/lib/up/safety/blocks";
import { FakeUpServer, type Result } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick } from "./chat-harness";

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
}

/** The block routes over the fake server, throwing when it refuses or cannot be reached. */
function blockApi(s: FakeUpServer, userId: string, state: { offline?: boolean } = {}): BlockApi {
  const route = (method: string, rest: string): unknown => {
    if (state.offline) throw new TypeError("Failed to fetch");
    const result = s.route(userId, method, rest, new URLSearchParams(), undefined, null) as Result | null;
    if (!result || "error" in result) throw new Error("refused");
    return result.data;
  };
  return {
    listBlocks: async () => (route("GET", "/blocks") as { blocks: BlockedPerson[] }).blocks,
    putBlock: async (target) => (route("PUT", `/blocks/${target}`) as { block: BlockedPerson }).block,
    deleteBlock: async (target) => {
      route("DELETE", `/blocks/${target}`);
    },
  };
}

afterEach(() => {
  stopAll();
});

describe("blocking a person", () => {
  it("their direct messages no longer reach the blocker, and they are told nothing", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conv = await ben.messenger.openDirect(ASHA);
    await ben.messenger.sendText(conv.id, "before");
    await settle([asha, ben]);
    expect((await thread(asha, conv.id)).map((m) => m.body)).toEqual(["before"]);

    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    expect(asha.messenger.isPersonBlocked(BEN)).toBe(true);
    expect(asha.messenger.blockedPeople()).toEqual([BEN]);

    const sent = await ben.messenger.sendText(conv.id, "after");
    await settle([asha, ben]);
    // Nothing was stored for Asha's device, and nothing new is in her thread.
    expect(s.mailboxes.get(asha.deviceId)?.length ?? 0).toBe(0);
    expect((await thread(asha, conv.id)).map((m) => m.body)).toEqual(["before"]);
    // Ben's message looks sent, as any message to someone who is away does.
    const mine = (await thread(ben, conv.id)).find((m) => m.id === sent!.id);
    expect(mine?.status).toBe("sent");
    expect(ben.messenger.isPersonBlocked(ASHA)).toBe(false);
  });

  it("the device drops a blocked person's direct message on a road that never asks the server", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conv = await ben.messenger.openDirect(ASHA);
    await ben.messenger.sendText(conv.id, "before");
    await settle([asha, ben]);

    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    s.blocksEnforced = false; // the mesh: packets pass from phone to phone
    await ben.messenger.sendText(conv.id, "by another road");
    await settle([asha, ben]);

    expect((await thread(asha, conv.id)).map((m) => m.body)).toEqual(["before"]);
    const record = asha.store.conversation(conv.id);
    expect(record?.unread ?? 0).toBeLessThanOrEqual(1); // only "before" could count
    expect(record?.last?.preview ?? "").not.toContain("another road");
    // The envelope was acknowledged, so it is not delivered again.
    expect(s.mailboxes.get(asha.deviceId)?.length ?? 0).toBe(0);
  });

  it("typing from a blocked person shows nowhere", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conv = await ben.messenger.openDirect(ASHA);
    await ben.messenger.sendText(conv.id, "hello");
    await settle([asha, ben]);
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    s.blocksEnforced = false;
    await ben.messenger.sendTyping(conv.id, "started");
    await settle([asha, ben]);
    expect(asha.messenger.typingUsers(conv.id)).toEqual([]);
  });

  it("in a shared group their messages still arrive (the thread collapses them)", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const group = await chiara.messenger.createGroup({ name: "Trip", memberIds: [ASHA, BEN] });
    await settle([asha, ben, chiara]);
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    await ben.messenger.sendText(group.id, "in the group");
    await settle([asha, ben, chiara]);
    const got = (await thread(asha, group.id)).find((m) => m.body === "in the group");
    expect(got?.senderUserId).toBe(BEN);
    expect(asha.messenger.isPersonBlocked(got!.senderUserId)).toBe(true);
  });

  it("Status: a blocked person is given no key, and theirs is not kept", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);

    const record = (id: string, author: string) => ({
      id,
      authorUserId: author,
      key: Buffer.alloc(32, 7).toString("base64"),
      expiresAt: new Date(tick() + 86_400_000).toISOString(),
      receivedAt: new Date(tick()).toISOString(),
      seen: true,
      viewSent: true,
      viewers: [],
    });
    const hers = "sts_000000000000000000000000000000a1";
    await asha.messenger.shareStatus(record(hers, ASHA), [ASHA, BEN, CHIARA]);
    await settle([asha, ben, chiara]);
    expect(chiara.store.status(hers)).not.toBeNull();
    expect(ben.store.status(hers)).toBeNull();
    // Nothing at all was sent towards Ben.
    expect(s.sends.some((send) => send.userId === ASHA && send.body.envelopes.some((e) => e.deviceId === ben.deviceId))).toBe(false);

    const his = "sts_000000000000000000000000000000b1";
    s.blocksEnforced = false; // even if it got past the server
    await ben.messenger.shareStatus(record(his, BEN), [ASHA, BEN, CHIARA]);
    await settle([asha, ben, chiara]);
    expect(chiara.store.status(his)).not.toBeNull();
    expect(asha.store.status(his)).toBeNull();
  });

  it("unblocking lets messages through again", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const conv = await ben.messenger.openDirect(ASHA);
    const api = blockApi(s, ASHA);
    await blockPerson(api, asha.messenger, BEN);
    await ben.messenger.sendText(conv.id, "lost");
    await settle([asha, ben]);
    await unblockPerson(api, asha.messenger, BEN);
    expect(asha.messenger.isPersonBlocked(BEN)).toBe(false);
    await ben.messenger.sendText(conv.id, "found");
    await settle([asha, ben]);
    expect((await thread(asha, conv.id)).map((m) => m.body)).toEqual(["found"]);
  });

  it("a block made on one device holds on the member's other device once it reads the list", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    expect(ashaTwo.messenger.isPersonBlocked(BEN)).toBe(false);
    expect(await syncBlocks(blockApi(s, ASHA), ashaTwo.messenger)).toBe(true);
    expect(ashaTwo.messenger.isPersonBlocked(BEN)).toBe(true);

    await unblockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    await syncBlocks(blockApi(s, ASHA), ashaTwo.messenger);
    expect(ashaTwo.messenger.isPersonBlocked(BEN)).toBe(false);
  });

  it("offline: the device keeps its list, and a block that cannot reach the server is not made", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    const offline = blockApi(s, ASHA, { offline: true });
    expect(await syncBlocks(offline, asha.messenger)).toBe(false);
    expect(asha.messenger.isPersonBlocked(BEN)).toBe(true);
    await expect(blockPerson(offline, asha.messenger, CHIARA)).rejects.toThrow();
    expect(asha.messenger.isPersonBlocked(CHIARA)).toBe(false);
    await expect(unblockPerson(offline, asha.messenger, BEN)).rejects.toThrow();
    expect(asha.messenger.isPersonBlocked(BEN)).toBe(true);
  });

  it("the block is kept sealed with the contact, and nobody can block themselves", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    await blockPerson(blockApi(s, ASHA), asha.messenger, BEN);
    expect(asha.store.contact(BEN)).toMatchObject({ userId: BEN, blocked: true, verified: false });
    await asha.messenger.setPersonBlocked(ASHA, true);
    expect(asha.messenger.isPersonBlocked(ASHA)).toBe(false);
    await expect(blockApi(s, ASHA).putBlock(ASHA)).rejects.toThrow();
  });
});
