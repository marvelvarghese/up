import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import { canStar, setStarred, starredMessages } from "@web-console-next/lib/up/actions/star";
import type { StarPayload } from "@web-console-next/lib/up/actions/wire";
import { historyRecords } from "@web-console-next/lib/up/backup/history";
import { toBase64 } from "@web-console-next/lib/up/base64";
import { WireError, decodePayload, encodePayload, newMessageId } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, tick } from "./chat-harness";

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

/** Every device id any of this member's sends has been addressed to since `from`. */
function addressed(s: FakeUpServer, userId: string, from: number): Set<string> {
  return new Set(s.sends.slice(from).filter((send) => send.userId === userId).flatMap((send) => send.body.envelopes.map((envelope) => envelope.deviceId)));
}

describe("AC-4 wire: the star payload", () => {
  const star: StarPayload = {
    v: 1,
    kind: "star",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    targetId: "fedcba9876543210fedcba9876543210",
    starred: true,
  };

  it("round-trips, starred and unstarred, and refuses a malformed one", () => {
    expect(decodePayload(encodePayload(star))).toEqual(star);
    expect(decodePayload(encodePayload({ ...star, starred: false }))).toEqual({ ...star, starred: false });
    const bad = (patch: Record<string, unknown>) => () => decodePayload(encodePayload({ ...star, ...patch } as StarPayload));
    expect(bad({ targetId: "x" })).toThrow(WireError);
    expect(bad({ starred: "yes" })).toThrow(WireError);
  });
});

describe("AC-4: starring", () => {
  it("is kept on the member's own devices and never reaches the other side of the chat", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const all = [asha, ashaTwo, ben];
    await settle(all);
    const conv = await asha.messenger.openDirect(BEN);
    await ben.messenger.openDirect(ASHA);
    await ben.messenger.sendText(conv.id, "The quay opens at six");
    await settle(all);
    const hers = await asha.messenger.sendText(conv.id, "Bring the ropes");
    await settle(all);
    const [bens] = (await asha.store.page(conv.id, null, 10)).filter((m) => !m.mine);

    const sendsBefore = s.sends.length;
    const starred = await setStarred(asha.messenger, conv.id, bens!.id, true);
    expect(starred?.starredAt).toBeDefined();
    await setStarred(asha.messenger, conv.id, hers.id, true);
    await settle(all);

    // Her other device has both stars.
    expect((await ashaTwo.store.message(bens!.id))?.starredAt).toBeDefined();
    expect((await ashaTwo.store.message(hers.id))?.starredAt).toBeDefined();
    // Ben's device was sent nothing at all for them, and his copies carry no mark.
    expect(addressed(s, ASHA, sendsBefore)).toEqual(new Set([ashaTwo.deviceId]));
    expect((await ben.store.message(bens!.id))?.starredAt).toBeUndefined();
    expect((await ben.store.message(hers.id))?.starredAt).toBeUndefined();
    expect(JSON.stringify(await ben.store.page(conv.id, null, 10))).not.toContain("starredAt");
    // Each was a send in the chat itself, marked for her own devices only, which the server holds it to.
    const starSends = s.sends.slice(sendsBefore).filter((send) => send.userId === ASHA);
    expect(starSends.length).toBeGreaterThan(0);
    for (const send of starSends) {
      expect(send.conversationId).toBe(conv.id);
      expect((send.body as { ownDevicesOnly?: boolean }).ownDevicesOnly).toBe(true);
    }
    // No conversation was made for it, and nobody's unread count or preview moved.
    expect(s.conversations.size).toBe(1);
    expect(ashaTwo.store.conversation(conv.id)?.last?.preview).toBe("Bring the ropes");
    expect(asha.store.outbox()).toEqual([]);

    // Unstarring on the second device comes back to the first.
    await setStarred(ashaTwo.messenger, conv.id, hers.id, false);
    await settle(all);
    expect((await asha.store.message(hers.id))?.starredAt).toBeUndefined();
    expect((await asha.store.message(bens!.id))?.starredAt).toBeDefined();
    // Starring what is already starred says nothing.
    const quiet = s.sends.length;
    expect(await setStarred(asha.messenger, conv.id, bens!.id, true)).toBeNull();
    await settle(all);
    expect(s.sends.length).toBe(quiet);
  });

  it("ignores a star that comes from anyone else", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await ben.messenger.openDirect(ASHA);
    const sent = await asha.messenger.sendText(conv.id, "Nothing special");
    await ben.messenger.sendText(conv.id, "Agreed");
    await settle([asha, ben]);

    // Ben's client is made to send Asha's device a star for her message, as an ordinary envelope.
    const payload: StarPayload = { v: 1, kind: "star", id: newMessageId(), conversationId: conv.id, sentAt: new Date(tick()).toISOString(), targetId: sent.id, starred: true };
    const encrypted = await ben.crypto.encrypt({ name: ASHA, deviceId: asha.deviceNumber }, encodePayload(payload));
    await asha.messenger.receive({
      id: `env_${"f".repeat(32)}`,
      conversationId: conv.id,
      senderUserId: BEN,
      senderDeviceId: ben.deviceId,
      senderDeviceNumber: ben.deviceNumber,
      type: encrypted.messageType,
      ciphertext: toBase64(encrypted.body),
      receivedAt: new Date(tick()).toISOString(),
    });
    await settle([asha, ben]);
    // Taken (it will not be delivered again) and ignored.
    expect(await asha.store.hasEnvelope(`env_${"f".repeat(32)}`)).toBe(true);
    expect((await asha.store.message(sent.id))?.starredAt).toBeUndefined();
    expect(await starredMessages(asha.store)).toEqual([]);
  });

  it("on a single device nothing is sent at all, and a star made offline is synced when the connection returns", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Only one device");
    await settle([asha, ben]);

    const before = s.sends.length;
    expect((await setStarred(asha.messenger, conv.id, sent.id, true))?.starredAt).toBeDefined();
    await settle([asha, ben]);
    expect(s.sends.length).toBe(before);
    expect(asha.store.outbox()).toEqual([]);
    expect((await ben.store.message(sent.id))?.starredAt).toBeUndefined();

    // A second device of hers is linked; the next star is made while the server cannot be reached.
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    await asha.messenger.sendText(conv.id, "Now two devices");
    await settle([asha, ashaTwo, ben]);
    const [first] = (await ashaTwo.store.page(conv.id, null, 10)).filter((m) => m.body === "Now two devices");
    s.sendFaults.push("network", "network");
    await setStarred(asha.messenger, conv.id, first!.id, true);
    expect((await asha.store.message(first!.id))?.starredAt).toBeDefined();
    await settle([asha, ashaTwo, ben]);
    expect((await ashaTwo.store.message(first!.id))?.starredAt).toBeDefined();
    expect((await ben.store.message(first!.id))?.starredAt).toBeUndefined();
    expect(asha.store.outbox()).toEqual([]);
  });

  it("lists starred messages newest first, for one chat or all, without what was deleted for everyone; a backup carries the stars", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const withBen = await asha.messenger.openDirect(BEN);
    const withChiara = await asha.messenger.openDirect(CHIARA);
    const one = await asha.messenger.sendText(withBen.id, "One");
    const two = await asha.messenger.sendText(withChiara.id, "Two");
    const three = await asha.messenger.sendText(withBen.id, "Three");
    await asha.messenger.sendText(withBen.id, "Not starred");
    await settle(all);
    for (const [conversationId, message] of [[withBen.id, one], [withChiara.id, two], [withBen.id, three]] as const) {
      await setStarred(asha.messenger, conversationId, message.id, true);
    }
    await settle(all);

    expect((await starredMessages(asha.store)).map((m) => m.body)).toEqual(["Three", "Two", "One"]);
    expect((await starredMessages(asha.store, withBen.id)).map((m) => m.body)).toEqual(["Three", "One"]);
    expect(await starredMessages(ben.store)).toEqual([]);

    const records = [];
    for await (const record of historyRecords(asha.store)) records.push(record);
    const backedUp = records.filter((r) => r.t === "message" && (r.v as { starredAt?: string }).starredAt).map((r) => (r.v as { body: string }).body);
    expect(backedUp.sort()).toEqual(["One", "Three", "Two"]);

    // Deleted for everyone: nothing left to star, and it leaves the list.
    await deleteForEveryone(asha.messenger.actions, withBen.id, three.id);
    await settle(all);
    const gone = (await asha.store.message(three.id))!;
    expect(gone.starredAt).toBeUndefined();
    expect(canStar(gone)).toBe(false);
    expect((await starredMessages(asha.store)).map((m) => m.body)).toEqual(["Two", "One"]);
    expect(await setStarred(asha.messenger, withBen.id, three.id, true)).toBeNull();
  });
});
