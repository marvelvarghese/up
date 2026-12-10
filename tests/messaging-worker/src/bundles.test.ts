import type { PreKeyBundle, PreKeyBundlesResponse, PreKeyCountResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import {
  ALICE,
  BOB,
  CAROL,
  LAST_RESORT_KEY_ID,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B,
  ORG_B_PUBLIC,
  SIGNED_PREKEY_ID,
  createHarness,
  ecKey,
  json,
  kyberKey,
  registerDevice,
  registration,
  type Harness,
} from "./helpers";

interface Envelope<T> {
  data: T;
  meta: { requestId: string; cursor: string | null };
}

const bundlesPath = (user: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/members/${user}/prekey-bundles`;

async function fetchBundles(h: Harness, caller: string, user: string, org = ORG_A_PUBLIC) {
  const res = await h.call("GET", bundlesPath(user, org), caller);
  if (res.status !== 200) throw new Error(`fetchBundles: ${res.status} ${await res.text()}`);
  return (await json<Envelope<PreKeyBundlesResponse>>(res)).data;
}

describe("messaging-worker prekey bundles", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("returns one bundle per active device, and consumes the one-time keys it returns", async () => {
    const request = registration({ identity: 1, oneTime: 3, kyberOneTime: 3, firstKeyId: 40 });
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 3, kyberOneTime: 3, firstKeyId: 40 });

    const data = await fetchBundles(h, BOB, ALICE);
    expect(data.userId).toBe(ALICE);
    expect(data.deviceIds).toEqual([device.id]);
    expect(data.devices).toEqual([{ deviceId: device.id, deviceNumber: 1 }]);
    expect(data.bundles).toHaveLength(1);

    const bundle = data.bundles[0]!;
    expect(bundle).toEqual({
      deviceId: device.id,
      deviceNumber: 1,
      registrationId: 1234,
      identityKey: request.identityKey,
      signedPreKey: request.signedPreKey,
      // The oldest available key of each kind goes first.
      oneTimePreKey: request.oneTimePreKeys[0],
      kyberPreKey: { ...request.kyberOneTimePreKeys[0], lastResort: false },
    });

    // Exactly those two rows are now consumed.
    const consumed = h.database.db
      .prepare("SELECT kind, key_id FROM messaging_prekeys WHERE consumed_at IS NOT NULL ORDER BY kind")
      .all() as Array<{ kind: string; key_id: number }>;
    expect(consumed.map((r) => ({ kind: r.kind, key_id: r.key_id }))).toEqual([
      { kind: "kyber_one_time", key_id: 40 },
      { kind: "one_time", key_id: 40 },
    ]);
    const count = await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/prekeys/count`, ALICE);
    expect((await json<Envelope<PreKeyCountResponse>>(count)).data.prekeys).toEqual({ oneTime: 2, kyberOneTime: 2 });
  });

  it("never hands the same one-time key to two fetches in a row", async () => {
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 3, kyberOneTime: 3 });
    const first = (await fetchBundles(h, BOB, ALICE)).bundles[0]!;
    const second = (await fetchBundles(h, BOB, ALICE)).bundles[0]!;
    const third = (await fetchBundles(h, BOB, ALICE)).bundles[0]!;
    expect([first, second, third].map((b) => b.oneTimePreKey?.keyId)).toEqual([1, 2, 3]);
    expect([first, second, third].map((b) => b.kyberPreKey.keyId)).toEqual([1, 2, 3]);
  });

  it("falls back when the one-time keys run out: no EC one-time key, the Kyber last-resort key", async () => {
    const request = registration({ oneTime: 1, kyberOneTime: 1 });
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 1, kyberOneTime: 1 });
    await fetchBundles(h, BOB, ALICE);

    for (let i = 0; i < 3; i++) {
      const bundle = (await fetchBundles(h, BOB, ALICE)).bundles[0]!;
      expect("oneTimePreKey" in bundle).toBe(false);
      expect(bundle.kyberPreKey).toEqual({ ...request.kyberLastResortPreKey, lastResort: true });
      expect(bundle.kyberPreKey.keyId).toBe(LAST_RESORT_KEY_ID);
      // The signed prekey is never consumed.
      expect(bundle.signedPreKey.keyId).toBe(SIGNED_PREKEY_ID);
    }
    // The last-resort key is reusable: it is still there, unconsumed.
    expect(h.database.count("messaging_prekeys", "kind = 'kyber_last_resort' AND consumed_at IS NULL")).toBe(1);
  });

  it("falls back per kind: EC keys can run out while Kyber one-time keys remain", async () => {
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 0, kyberOneTime: 2 });
    const bundle = (await fetchBundles(h, BOB, ALICE)).bundles[0]!;
    expect(bundle.oneTimePreKey).toBeUndefined();
    expect(bundle.kyberPreKey.lastResort).toBe(false);
  });

  it("covers every active device of the member and skips revoked ones", async () => {
    const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Laptop", firstKeyId: 1 });
    const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Phone", firstKeyId: 500 });
    const tablet = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Tablet", firstKeyId: 900 });
    await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${tablet.id}`, ALICE);

    const data = await fetchBundles(h, BOB, ALICE);
    expect([...data.deviceIds].sort()).toEqual([laptop.id, phone.id].sort());
    expect(data.bundles.map((b) => b.deviceId).sort()).toEqual([laptop.id, phone.id].sort());
    const byDevice = new Map(data.bundles.map((b) => [b.deviceId, b]));
    expect(byDevice.get(laptop.id)!.oneTimePreKey?.keyId).toBe(1);
    expect(byDevice.get(phone.id)!.oneTimePreKey?.keyId).toBe(500);
    // One key of each kind per device was consumed, and none of anyone else's.
    expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(4);
  });

  it("does not consume another member's keys", async () => {
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const bobs = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    await fetchBundles(h, BOB, ALICE);
    expect(h.database.count("messaging_prekeys", `device_id = '${bobs.uuid}' AND consumed_at IS NOT NULL`)).toBe(0);
  });

  it("lets a member fetch their own bundles (their other devices)", async () => {
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const data = await fetchBundles(h, ALICE, ALICE);
    expect(data.deviceIds).toEqual([device.id]);
  });

  it("answers an empty list for a member who has registered no device", async () => {
    const data = await fetchBundles(h, ALICE, BOB);
    expect(data).toEqual({ userId: BOB, deviceIds: [], devices: [], bundles: [] });
  });

  // ── Who may ask, and about whom ───────────────────────────

  describe("workspace isolation", () => {
    it("answers 404 for a member of another workspace, and consumes nothing", async () => {
      // Carol is a member of workspace B only, with a device there.
      await registerDevice(h, CAROL, ORG_B_PUBLIC, { identity: 3 });

      const res = await h.call("GET", bundlesPath(CAROL, ORG_A_PUBLIC), ALICE);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(0);
    });

    it("answers 404 to a caller from another workspace, and consumes nothing", async () => {
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });

      const res = await h.call("GET", bundlesPath(ALICE, ORG_A_PUBLIC), CAROL);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(0);
    });

    it("does not reach a member's devices in one workspace through another they share", async () => {
      // Alice has a device in A. Carol shares workspace B with Alice, where
      // Alice has no device. B must not expose A's bundle.
      h.directory.add(ORG_B, ALICE, "builder");
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });

      const data = await fetchBundles(h, CAROL, ALICE, ORG_B_PUBLIC);
      expect(data).toEqual({ userId: ALICE, deviceIds: [], devices: [], bundles: [] });
      expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(0);
    });

    it("makes a member of another workspace indistinguishable from nobody", async () => {
      await registerDevice(h, CAROL, ORG_B_PUBLIC, { identity: 3 });
      const nobody = `usr_${"f".repeat(32)}`;

      const other = await h.call("GET", bundlesPath(CAROL), ALICE);
      const unknown = await h.call("GET", bundlesPath(nobody), ALICE);
      const outsider = await h.call("GET", bundlesPath(ALICE), CAROL);

      expect([other.status, unknown.status, outsider.status]).toEqual([404, 404, 404]);
      const bodies = await Promise.all([other, unknown, outsider].map((r) => r.text()));
      expect(bodies[1]).toBe(bodies[0]);
      expect(bodies[2]).toBe(bodies[0]);
    });

    it("answers 404 for a member who has been removed, even though their device row exists", async () => {
      await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
      h.directory.remove(ORG_A, BOB);

      const res = await h.call("GET", bundlesPath(BOB), ALICE);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(0);
    });

    it("answers 404 for a user id that is not one", async () => {
      const res = await h.call("GET", bundlesPath("not%20a%20user"), ALICE);
      expect(res.status).toBe(404);
    });

    it("needs the actor the edge forwards", async () => {
      const res = await h.call("GET", bundlesPath(ALICE), null);
      expect(res.status).toBe(401);
    });

    it("only answers GET", async () => {
      const res = await h.call("POST", bundlesPath(ALICE), BOB, {});
      expect(res.status).toBe(405);
    });
  });

  // ── The rule that carries the security model ──────────────

  describe("fifty fetches at once", () => {
    const FETCHES = 50;
    const EC_KEYS = 30;
    const KYBER_KEYS = 20;

    it("never returns a one-time key twice, and falls back to the last-resort Kyber key", async () => {
      h.close();
      // Every statement and batch waits a random moment first, so the fifty
      // requests interleave differently on every run.
      h = createHarness({ jitter: true });
      const request = registration({ oneTime: EC_KEYS, kyberOneTime: KYBER_KEYS });
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: EC_KEYS, kyberOneTime: KYBER_KEYS });

      const responses = await Promise.all(
        Array.from({ length: FETCHES }, () => h.call("GET", bundlesPath(ALICE), BOB)),
      );
      expect(responses.map((r) => r.status)).toEqual(Array.from({ length: FETCHES }, () => 200));

      const bundles: PreKeyBundle[] = [];
      for (const response of responses) {
        const body = await json<Envelope<PreKeyBundlesResponse>>(response);
        expect(body.data.deviceIds).toEqual([device.id]);
        expect(body.data.bundles).toHaveLength(1);
        bundles.push(body.data.bundles[0]!);
      }

      // EC one-time keys: thirty fetches got one each, all different; twenty got none.
      const ecIds = bundles.filter((b) => b.oneTimePreKey).map((b) => b.oneTimePreKey!.keyId);
      expect(ecIds).toHaveLength(EC_KEYS);
      expect(new Set(ecIds).size).toBe(EC_KEYS);
      expect([...ecIds].sort((a, b) => a - b)).toEqual(request.oneTimePreKeys.map((k) => k.keyId));
      expect(bundles.filter((b) => !b.oneTimePreKey)).toHaveLength(FETCHES - EC_KEYS);

      // Kyber: twenty fetches got a one-time key each, all different; thirty
      // got the last-resort key.
      const kyberOneTime = bundles.filter((b) => !b.kyberPreKey.lastResort).map((b) => b.kyberPreKey.keyId);
      expect(kyberOneTime).toHaveLength(KYBER_KEYS);
      expect(new Set(kyberOneTime).size).toBe(KYBER_KEYS);
      const lastResort = bundles.filter((b) => b.kyberPreKey.lastResort);
      expect(lastResort).toHaveLength(FETCHES - KYBER_KEYS);
      for (const bundle of lastResort) {
        expect(bundle.kyberPreKey).toEqual({ ...request.kyberLastResortPreKey, lastResort: true });
      }

      // And each key that went out was the key that was uploaded under that id.
      for (const bundle of bundles) {
        if (bundle.oneTimePreKey) expect(bundle.oneTimePreKey.publicKey).toBe(ecKey(1000 + bundle.oneTimePreKey.keyId));
        if (!bundle.kyberPreKey.lastResort) expect(bundle.kyberPreKey.publicKey).toBe(kyberKey(5000 + bundle.kyberPreKey.keyId));
      }

      // The database agrees: every one-time key is consumed, exactly once.
      expect(h.database.count("messaging_prekeys", "kind = 'one_time' AND consumed_at IS NOT NULL")).toBe(EC_KEYS);
      expect(h.database.count("messaging_prekeys", "kind = 'kyber_one_time' AND consumed_at IS NOT NULL")).toBe(KYBER_KEYS);
      expect(h.database.count("messaging_prekeys", "kind IN ('one_time','kyber_one_time') AND consumed_at IS NULL")).toBe(0);

      process.stdout.write(
        `[concurrency] ${FETCHES} parallel bundle fetches, device with ${EC_KEYS} EC + ${KYBER_KEYS} Kyber one-time keys: ` +
          `EC one-time keys returned ${ecIds.length} (distinct ${new Set(ecIds).size}, duplicates ${ecIds.length - new Set(ecIds).size}), ` +
          `no EC key ${bundles.length - ecIds.length}; ` +
          `Kyber one-time ${kyberOneTime.length} (distinct ${new Set(kyberOneTime).size}, duplicates ${kyberOneTime.length - new Set(kyberOneTime).size}), ` +
          `Kyber last-resort fallback ${lastResort.length}\n`,
      );
    });

    it("the same harness catches a read-then-write consume (so the test above can fail)", async () => {
      // A negative control. This is the consume written the wrong way round:
      // SELECT the next key, then UPDATE it in a second statement. Run fifty
      // of these through the same jittered binding and keys are handed out
      // more than once, which is exactly what the test above would report if
      // the repository ever regressed to this shape.
      h.close();
      h = createHarness({ jitter: true });
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: EC_KEYS, kyberOneTime: 0 });
      const executor = createSqlExecutor(h.database.binding);

      async function naiveConsume(): Promise<number | null> {
        const next = await executor.execute<{ key_id: number }>(
          `SELECT key_id FROM messaging_prekeys
           WHERE device_id = $1 AND kind = 'one_time' AND consumed_at IS NULL
           ORDER BY key_id LIMIT 1`,
          [device.uuid],
        );
        const row = next.rows[0];
        if (!row) return null;
        await executor.execute(
          `UPDATE messaging_prekeys SET consumed_at = $2 WHERE device_id = $1 AND kind = 'one_time' AND key_id = $3`,
          [device.uuid, new Date().toISOString(), row.key_id],
        );
        return row.key_id;
      }

      const handedOut = (await Promise.all(Array.from({ length: FETCHES }, naiveConsume))).filter(
        (id): id is number => id !== null,
      );
      const duplicates = handedOut.length - new Set(handedOut).size;
      expect(duplicates).toBeGreaterThan(0);
      process.stdout.write(
        `[concurrency] negative control, read-then-write consume through the same harness: ` +
          `${handedOut.length} hand-outs of only ${new Set(handedOut).size} distinct keys (${duplicates} duplicates)\n`,
      );
    });

    it("holds across two devices and two members fetched at once", async () => {
      h.close();
      h = createHarness({ jitter: true });
      const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 10, kyberOneTime: 10, firstKeyId: 1 });
      const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, oneTime: 5, kyberOneTime: 5, firstKeyId: 1 });
      await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, oneTime: 10, kyberOneTime: 10, firstKeyId: 1 });

      const responses = await Promise.all(
        Array.from({ length: FETCHES }, (_, i) =>
          i % 2 === 0 ? h.call("GET", bundlesPath(ALICE), BOB) : h.call("GET", bundlesPath(BOB), ALICE),
        ),
      );
      const seen = new Map<string, number[]>();
      for (const response of responses) {
        expect(response.status).toBe(200);
        const body = await json<Envelope<PreKeyBundlesResponse>>(response);
        for (const bundle of body.data.bundles) {
          if (!bundle.oneTimePreKey) continue;
          const ids = seen.get(bundle.deviceId) ?? [];
          ids.push(bundle.oneTimePreKey.keyId);
          seen.set(bundle.deviceId, ids);
        }
      }
      for (const ids of seen.values()) expect(new Set(ids).size).toBe(ids.length);
      expect(seen.get(laptop.id)).toHaveLength(10);
      expect(seen.get(phone.id)).toHaveLength(5);
      expect(h.database.count("messaging_prekeys", "kind = 'one_time' AND consumed_at IS NULL")).toBe(0);
    });
  });

  it("uses one consuming statement for all of a member's devices", async () => {
    // The shape the design asks for: UPDATE … RETURNING, no SELECT-then-UPDATE.
    const { CONSUME_ONE_TIME_PREKEYS_SQL } = await import("@saas/db/messaging");
    expect(CONSUME_ONE_TIME_PREKEYS_SQL).toMatch(/^UPDATE messaging_prekeys\s+SET consumed_at = \$1/);
    expect(CONSUME_ONE_TIME_PREKEYS_SQL).toMatch(/RETURNING device_id, kind, key_id, public_key, signature$/);
    expect(CONSUME_ONE_TIME_PREKEYS_SQL).toContain("p.consumed_at IS NULL");
  });
});
