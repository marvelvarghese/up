import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type { PreKeyBundlesResponse } from "@saas/contracts/messaging";
import {
  ALICE,
  BOB,
  ORG_A_PUBLIC,
  ORG_B,
  ORG_B_PUBLIC,
  createHarness,
  ecKey,
  json,
  kyberKey,
  registerDevice,
  signature,
  type Harness,
} from "./helpers";

// Two things UP2 left for UP3: a member fetching their own bundles must be
// able to leave out the device that is asking, and consumed one-time keys
// must not accumulate for ever.

interface Envelope<T> {
  data: T;
}

const bundles = (user: string, query = "", org = ORG_A_PUBLIC) =>
  `/v1/organizations/${org}/members/${user}/prekey-bundles${query}`;

function consumed(h: Harness, deviceUuid: string): number {
  return h.database.count("messaging_prekeys", `device_id = '${deviceUuid}' AND consumed_at IS NOT NULL`);
}

describe("prekey bundles: excludeDevice", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("without it, a member fetching their own bundles spends a key of the device that is asking", async () => {
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "laptop" });
    await h.call("GET", bundles(ALICE), ALICE);
    expect([consumed(h, phone.uuid), consumed(h, laptop.uuid)]).toEqual([2, 2]);
  });

  it("leaves the asking device out: not listed, no bundle, none of its keys spent", async () => {
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "laptop" });

    const res = await h.call("GET", bundles(ALICE, `?excludeDevice=${phone.id}`), ALICE);
    expect(res.status).toBe(200);
    const { data } = await json<Envelope<PreKeyBundlesResponse>>(res);
    expect(data.deviceIds).toEqual([laptop.id]);
    expect(data.devices).toEqual([{ deviceId: laptop.id, deviceNumber: 2 }]);
    expect(data.bundles.map((b) => b.deviceId)).toEqual([laptop.id]);

    expect(consumed(h, phone.uuid)).toBe(0);
    expect(consumed(h, laptop.uuid)).toBe(2);
  });

  it("answers an empty set for a member whose only device is the one asking", async () => {
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const { data } = await json<Envelope<PreKeyBundlesResponse>>(
      await h.call("GET", bundles(ALICE, `?excludeDevice=${phone.id}`), ALICE),
    );
    expect(data).toEqual({ userId: ALICE, deviceIds: [], devices: [], bundles: [] });
    expect(consumed(h, phone.uuid)).toBe(0);
  });

  it("is refused on someone else's bundles, and spends nothing", async () => {
    const alices = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const bobs = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    // Bob asks for Alice's bundles "excluding" her only device, to see whether he can make her unreachable to himself, or probe.
    for (const device of [alices, bobs]) {
      const res = await h.call("GET", bundles(ALICE, `?excludeDevice=${device.id}`), BOB);
      expect(res.status).toBe(422);
    }
    expect(consumed(h, alices.uuid)).toBe(0);
    // Without the parameter the fetch is the ordinary one.
    expect((await h.call("GET", bundles(ALICE), BOB)).status).toBe(200);
    expect(consumed(h, alices.uuid)).toBe(2);
  });

  it("answers 404 when the device is not one of the caller's active devices, and spends nothing", async () => {
    h.directory.add(ORG_B, ALICE);
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const bobs = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    const elsewhere = await registerDevice(h, ALICE, ORG_B_PUBLIC, { identity: 1 });
    const revoked = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "old" });
    await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${revoked.id}`, ALICE);

    for (const id of [bobs.id, elsewhere.id, revoked.id, `dev_${"0".repeat(32)}`]) {
      expect((await h.call("GET", bundles(ALICE, `?excludeDevice=${id}`), ALICE)).status).toBe(404);
    }
    expect(consumed(h, phone.uuid)).toBe(0);
  });

  it("answers 422 for a value that is not a device id", async () => {
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    expect((await h.call("GET", bundles(ALICE, "?excludeDevice=me"), ALICE)).status).toBe(422);
  });
});

describe("consumed one-time prekeys are pruned at replenish", () => {
  let h: Harness;
  const DAY = 86_400_000;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  const more = (first: number) => ({
    oneTimePreKeys: [{ keyId: first, publicKey: ecKey(8000 + first) }],
    kyberOneTimePreKeys: [{ keyId: first, publicKey: kyberKey(8000 + first), signature: signature(8000 + first) }],
  });

  it("drops rows consumed more than seven days ago, keeps recent ones and every unconsumed key", async () => {
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 6, kyberOneTime: 6 });
    // Three fetches consume three keys of each kind.
    for (let i = 0; i < 3; i++) await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);
    expect(consumed(h, device.uuid)).toBe(6);

    // Age them: ids 1 → 8 days ago, 2 → exactly 7 days and a minute, 3 → 6 days.
    const age = (keyId: number, ms: number) =>
      h.database.db
        .prepare("UPDATE messaging_prekeys SET consumed_at = ? WHERE device_id = ? AND key_id = ? AND consumed_at IS NOT NULL")
        .run(new Date(Date.now() - ms).toISOString(), device.uuid, keyId);
    age(1, 8 * DAY);
    age(2, MESSAGING_LIMITS.consumedPreKeyRetentionDays * DAY + 60_000);
    age(3, 6 * DAY);

    const res = await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/prekeys`, ALICE, more(100));
    expect(res.status).toBe(200);

    const left = h.database.db
      .prepare("SELECT key_id, kind, consumed_at IS NOT NULL AS used FROM messaging_prekeys WHERE device_id = ? AND kind IN ('one_time','kyber_one_time') ORDER BY kind, key_id")
      .all(device.uuid) as Array<{ key_id: number; kind: string; used: number }>;
    const ids = (kind: string, used: number) => left.filter((r) => r.kind === kind && r.used === used).map((r) => r.key_id);
    // Consumed and old: gone. Consumed and recent: kept. Never consumed: untouched, plus the new one.
    expect(ids("one_time", 1)).toEqual([3]);
    expect(ids("kyber_one_time", 1)).toEqual([3]);
    expect(ids("one_time", 0)).toEqual([4, 5, 6, 100]);
    expect(ids("kyber_one_time", 0)).toEqual([4, 5, 6, 100]);
    // The signed prekey and the last-resort key are never consumed and never pruned.
    expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind IN ('signed','kyber_last_resort')`)).toBe(2);
  });

  it("only prunes the device being replenished", async () => {
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 2, kyberOneTime: 2 });
    const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "laptop", oneTime: 2, kyberOneTime: 2 });
    await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);
    h.database.db
      .prepare("UPDATE messaging_prekeys SET consumed_at = ? WHERE consumed_at IS NOT NULL")
      .run(new Date(Date.now() - 30 * DAY).toISOString());

    await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/devices/${phone.id}/prekeys`, ALICE, more(50));
    expect(consumed(h, phone.uuid)).toBe(0);
    expect(consumed(h, laptop.uuid)).toBe(2);
  });

  it("still refuses a key id whose consumed row is younger than seven days", async () => {
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 1, kyberOneTime: 0 });
    await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);
    const res = await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/prekeys`, ALICE, {
      oneTimePreKeys: [{ keyId: 1, publicKey: ecKey(4000) }],
    });
    expect(res.status).toBe(409);
  });

  it("does not prune when the upload is refused: the batch is all or nothing", async () => {
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 3, kyberOneTime: 0 });
    await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);
    h.database.db
      .prepare("UPDATE messaging_prekeys SET consumed_at = ? WHERE consumed_at IS NOT NULL")
      .run(new Date(Date.now() - 30 * DAY).toISOString());
    // Key id 2 is still there, unconsumed: the upload conflicts.
    const res = await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/prekeys`, ALICE, {
      oneTimePreKeys: [{ keyId: 2, publicKey: ecKey(4001) }],
    });
    expect(res.status).toBe(409);
    expect(consumed(h, device.uuid)).toBe(1);
  });
});
