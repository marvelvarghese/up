// up-groups GR-5: who sees a Status. One function decides the audience; the
// key goes only to the chosen members' devices, everyone else gets a skip of
// the same length, and someone left out cannot open the item even with its
// ciphertext in hand.
import { fromBase64, toBase64 } from "@web-console-next/lib/up/base64";
import {
  DEFAULT_STATUS_AUDIENCE,
  parseStatusAudience,
  readStatusAudience,
  saveStatusAudience,
  statusAudience,
  statusSkipFor,
  statusSkipped,
  type StatusAudienceSetting,
  type StatusSkipPayload,
} from "@web-console-next/lib/up/groups/status-audience";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, type StatusRecord } from "@web-console-next/lib/up/message-store";
import { buildStatusBoard, decryptStatus, encryptStatus, statusKeyFromBase64, type StatusContent } from "@web-console-next/lib/up/status";
import { WireError, decodePayload, encodePayload, type StatusKeyPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, tick, type TestDevice } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";
const EVERYONE = [ASHA, BEN, CHIARA, DAVE];
const CONTENT: StatusContent = { type: "text", text: "For Ben's eyes only", background: "#0f766e" };

function server(): FakeUpServer {
  const created = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
  ]);
  created.now = () => new Date(tick());
  return created;
}

/** Seal an item and give the server its ciphertext, as the Status provider does; `share` then sends the key to the audience. */
async function seal(s: FakeUpServer, author: TestDevice) {
  const sealed = await encryptStatus(CONTENT);
  const posted = s.route(author.userId, "POST", "/status", new URLSearchParams(), { authorDeviceId: author.deviceId, ciphertext: toBase64(sealed.ciphertext) }, null);
  const status = (posted as { data: { status: { id: string; createdAt: string; expiresAt: string } } }).data.status;
  const record: StatusRecord = {
    id: status.id,
    authorUserId: author.userId,
    key: toBase64(sealed.key),
    expiresAt: status.expiresAt,
    receivedAt: status.createdAt,
    seen: true,
    viewSent: true,
    viewers: [],
  };
  const share = async (members: string[], setting: StatusAudienceSetting, blocked: string[] = []) => {
    const audience = statusAudience({ members, selfId: author.userId, setting, blocked });
    await author.messenger.shareStatus(record, audience, statusSkipped(members, author.userId, audience, blocked));
  };
  return { id: status.id, key: record.key, expiresAt: status.expiresAt, ciphertext: sealed.ciphertext, share };
}

async function post(s: FakeUpServer, author: TestDevice, members: string[], setting: StatusAudienceSetting, blocked: string[] = []) {
  const item = await seal(s, author);
  await item.share(members, setting, blocked);
  return item;
}

const listed = (s: FakeUpServer, as: string) =>
  (s.route(as, "GET", "/status", new URLSearchParams(), undefined, null) as { data: { items: never[] } }).data.items;

afterEach(() => stopAll());

describe("GR-5 statusAudience: the one function that decides who gets the key", () => {
  it("is everyone but the poster by default", () => {
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: DEFAULT_STATUS_AUDIENCE })).toEqual([BEN, CHIARA, DAVE]);
  });

  it("leaves out the people named in 'except', and keeps only those named in 'only'", () => {
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "except", userIds: [CHIARA] } })).toEqual([BEN, DAVE]);
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "only", userIds: [DAVE, BEN] } })).toEqual([BEN, DAVE]);
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "only", userIds: [] } })).toEqual([]);
  });

  it("never includes a blocked person, the poster, or someone who is not in the workspace any more", () => {
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: DEFAULT_STATUS_AUDIENCE, blocked: [BEN] })).toEqual([CHIARA, DAVE]);
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "only", userIds: [BEN, CHIARA] }, blocked: [BEN] })).toEqual([CHIARA]);
    expect(statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "only", userIds: [ASHA, "usr_gone"] } })).toEqual([]);
    expect(statusAudience({ members: [BEN, BEN, ASHA], selfId: ASHA, setting: DEFAULT_STATUS_AUDIENCE })).toEqual([BEN]);
  });

  it("gives everyone else a skip", () => {
    const audience = statusAudience({ members: EVERYONE, selfId: ASHA, setting: { mode: "only", userIds: [BEN] } });
    expect(statusSkipped(EVERYONE, ASHA, audience)).toEqual([CHIARA, DAVE]);
    expect(statusSkipped(EVERYONE, ASHA, [BEN, CHIARA, DAVE])).toEqual([]);
    expect(statusSkipped(EVERYONE, ASHA, audience, [CHIARA])).toEqual([DAVE]);
  });
});

describe("GR-5 the choice is remembered on the device", () => {
  it("is sealed in the device's store and read back when the store opens again", async () => {
    const backend = memoryBackend();
    const store = await MessageStore.open(backend, "test.audience");
    expect(readStatusAudience(store)).toEqual({ mode: "everyone" });
    await saveStatusAudience(store, { mode: "only", userIds: [BEN, BEN, CHIARA] });
    expect(readStatusAudience(store)).toEqual({ mode: "only", userIds: [BEN, CHIARA] });

    // At rest it is ciphertext: no member id is readable in the record.
    const raw = [...backend.raw.settings.values()];
    expect(raw.length).toBeGreaterThan(0);
    for (const record of raw) expect(Buffer.from(record.ciphertext).toString("latin1")).not.toContain(BEN);

    const reopened = await MessageStore.open(backend, "test.audience");
    expect(readStatusAudience(reopened)).toEqual({ mode: "only", userIds: [BEN, CHIARA] });
    // "Everyone except nobody" is everyone.
    expect(await saveStatusAudience(reopened, { mode: "except", userIds: [] })).toEqual({ mode: "everyone" });
  });

  it("opens a store made before there were settings, as everyone", async () => {
    const backend = memoryBackend();
    const older = await MessageStore.open(backend, "test.older");
    await older.commit({ statuses: [] });
    expect(backend.raw.settings.size).toBe(0);
    expect(readStatusAudience(await MessageStore.open(backend, "test.older"))).toEqual({ mode: "everyone" });
  });

  it("reads anything malformed as everyone", () => {
    for (const value of [null, 7, "only", { mode: "only" }, { mode: "only", userIds: "ben" }, { mode: "some", userIds: [] }, { mode: "except", userIds: [7] }]) {
      expect(parseStatusAudience(value)).toEqual({ mode: "everyone" });
    }
  });
});

describe("GR-5 the skip that stands in for the key", () => {
  const key: StatusKeyPayload = {
    v: 1,
    kind: "status-key",
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-23T00:00:00.000Z",
    statusId: "sts_" + "a".repeat(32),
    key: Buffer.alloc(32, 7).toString("base64"),
    expiresAt: "2026-12-24T00:00:00.000Z",
  };

  it("is exactly as long as the key's payload, round-trips, and carries nothing of the key", () => {
    const skip = statusSkipFor(key, key);
    expect(encodePayload(skip).length).toBe(encodePayload(key).length);
    expect(new TextEncoder().encode(JSON.stringify(skip)).length).toBe(new TextEncoder().encode(JSON.stringify(key)).length);
    expect(decodePayload(encodePayload(skip))).toEqual(skip);
    expect(JSON.stringify(skip)).not.toContain(key.key);
    expect(skip).toMatchObject({ kind: "status-skip", statusId: key.statusId, expiresAt: key.expiresAt });
    // Random each time.
    expect(statusSkipFor(key, key).pad).not.toBe(skip.pad);
  });

  it("refuses a malformed one", () => {
    const skip = statusSkipFor(key, key);
    for (const patch of [{ statusId: "x" }, { pad: 7 }, { pad: "!".repeat(10) }, { expiresAt: "never" }]) {
      expect(() => decodePayload(encodePayload({ ...skip, ...patch } as unknown as StatusSkipPayload))).toThrow(WireError);
    }
  });
});

describe("GR-5 posting to a chosen audience", () => {
  it("sends the key only to the chosen people's devices; the others hold no key, see no item, and cannot open the ciphertext", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ashaTwo = await addDevice(s, ASHA, { sameIdentityAs: asha });
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ashaTwo, ben, chiara];
    const members = [ASHA, BEN, CHIARA];

    const sendsBefore = s.sends.length;
    const item = await post(s, asha, members, { mode: "only", userIds: [BEN] });
    await settle(all);

    // Ben, and Asha's other device, can open it.
    for (const device of [ben, ashaTwo]) {
      const record = device.store.status(item.id)!;
      expect(record.key).toBe(item.key);
      expect(await decryptStatus(item.ciphertext, statusKeyFromBase64(record.key))).toEqual(CONTENT);
    }

    // Chiara's device was told to leave the item out, and was given no key.
    const skipped = chiara.store.status(item.id)!;
    expect(skipped).toMatchObject({ authorUserId: ASHA, key: "", skipped: true });
    const now = Date.parse(s.now().toISOString());
    expect(buildStatusBoard(listed(s, CHIARA), chiara.store.statuses(), { selfId: CHIARA, now })).toEqual({ mine: [], recent: [], viewed: [] });
    expect(buildStatusBoard(listed(s, BEN), ben.store.statuses(), { selfId: BEN, now }).recent.map((a) => a.userId)).toEqual([ASHA]);

    // She can fetch the ciphertext (the list is the same for every member), and cannot open it:
    // not with anything her device holds, and nothing that reached her device contains the key.
    const fetched = s.route(CHIARA, "GET", `/status/${item.id}`, new URLSearchParams(), undefined, null) as { data: { item: { ciphertext: string } } };
    const ciphertext = fromBase64(fetched.data.item.ciphertext);
    expect(Buffer.from(ciphertext).equals(Buffer.from(item.ciphertext))).toBe(true);
    for (const record of chiara.store.statuses()) {
      expect(record.key).toBe("");
      await expect(decryptStatus(ciphertext, new Uint8Array(32))).rejects.toThrow();
    }
    const toChiara = s.sends
      .slice(sendsBefore)
      .flatMap((send) => send.body.envelopes)
      .filter((envelope) => envelope.deviceId === chiara.deviceId)
      .map((envelope) => Buffer.from(envelope.ciphertext, "base64").toString("utf8"));
    expect(toChiara.length).toBeGreaterThan(0);
    // (The fake crypto keeps the plaintext readable inside its "ciphertext": the key would show if it were there.)
    for (const body of toChiara) {
      const plaintext = Buffer.from((JSON.parse(body) as { pt: string }).pt, "base64").toString("latin1");
      expect(plaintext).toContain("status-skip");
      expect(plaintext).not.toContain(item.key);
    }

    // What the server saw: one envelope to each member's device, the same length whoever was chosen.
    const lengths = (deviceId: string) =>
      s.sends
        .slice(sendsBefore)
        .flatMap((send) => send.body.envelopes)
        .filter((envelope) => envelope.deviceId === deviceId)
        .map((envelope) => Buffer.from((JSON.parse(Buffer.from(envelope.ciphertext, "base64").toString("utf8")) as { pt: string }).pt, "base64").length);
    expect(lengths(chiara.deviceId)).toEqual(lengths(ben.deviceId));
  });

  it("leaves a blocked person out whatever the member chose", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const item = await post(s, asha, [ASHA, BEN, CHIARA], { mode: "everyone" }, [BEN]);
    await settle([asha, ben, chiara]);
    // A blocked person is sent nothing at all: no key, and no skip.
    expect(ben.store.status(item.id)).toBeNull();
    expect(chiara.store.status(item.id)?.key).toBe(item.key);
  });

  it("takes a skip only from the item's author: nobody else can hide a Status from a member", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    const forge = async (statusId: string, expiresAt: string) => {
      const conversation = await chiara.messenger.openDirect(BEN);
      const forged = statusSkipFor(
        { statusId, key: Buffer.alloc(32, 1).toString("base64"), expiresAt },
        { id: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex"), conversationId: conversation.id, sentAt: new Date().toISOString() },
      );
      await chiara.store.commit({ outbox: [{ id: forged.id, conversationId: conversation.id, createdAt: forged.sentAt, payload: forged, attempt: null, tries: 0 }] });
      chiara.messenger.pump();
      await settle(all);
    };
    const board = () => buildStatusBoard(listed(s, BEN), ben.store.statuses(), { selfId: BEN, now: Date.parse(s.now().toISOString()) });

    // After the key reached Ben: Chiara's skip changes nothing.
    const first = await post(s, asha, [ASHA, BEN, CHIARA], { mode: "everyone" });
    await settle(all);
    await forge(first.id, ben.store.status(first.id)!.expiresAt);
    expect(ben.store.status(first.id)).toMatchObject({ authorUserId: ASHA, key: first.key });

    // Before the key reaches Ben (she read the item's id off the list the moment it was posted):
    // the key still lands, and the item shows.
    const second = await seal(s, asha);
    await forge(second.id, second.expiresAt);
    expect(ben.store.status(second.id)).toMatchObject({ authorUserId: CHIARA, key: "", skipped: true });
    expect(board().recent.flatMap((author) => author.items.map((entry) => entry.id))).toContain(second.id);
    await second.share([ASHA, BEN, CHIARA], { mode: "everyone" });
    await settle(all);
    expect(ben.store.status(second.id)).toMatchObject({ authorUserId: ASHA, key: second.key });
    expect(await decryptStatus(second.ciphertext, statusKeyFromBase64(ben.store.status(second.id)!.key))).toEqual(CONTENT);
  });
});
