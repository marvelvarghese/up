import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type {
  ListDevicesResponse,
  PreKeyCountResponse,
  PublicDevice,
  RegisterDeviceResponse,
  ReplenishPreKeysResponse,
  RevokeDeviceResponse,
} from "@saas/contracts/messaging";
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
  failingFetcher,
  json,
  kyberKey,
  registerDevice,
  registration,
  signature,
  type Harness,
} from "./helpers";

interface Envelope<T> {
  data: T;
  meta: { requestId: string; cursor: string | null };
}

interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

const devicesPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/devices`;

describe("messaging-worker devices", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  // ── Registration ──────────────────────────────────────────

  describe("POST /devices", () => {
    it("registers a device with its identity key and prekeys", async () => {
      const request = registration({ oneTime: 100, kyberOneTime: 100 });
      const res = await h.call("POST", devicesPath(), ALICE, request);
      expect(res.status).toBe(201);

      const body = await json<Envelope<RegisterDeviceResponse>>(res);
      expect(body.meta.requestId).toBe("req_test");
      expect(body.data.device.id).toMatch(/^dev_[0-9a-f]{32}$/);
      expect(body.data.device.name).toBe("Chrome on Mac");
      expect(body.data.device.registrationId).toBe(1234);
      expect(body.data.device.identityKey).toBe(request.identityKey);
      expect(body.data.device.revokedAt).toBeNull();
      expect(body.data.revokedDeviceIds).toEqual([]);
      expect(body.data.prekeys).toEqual({ oneTime: 100, kyberOneTime: 100 });

      expect(h.database.count("messaging_devices")).toBe(1);
      // signed + last resort + 100 + 100
      expect(h.database.count("messaging_prekeys")).toBe(202);
      expect(h.database.count("messaging_prekeys", "kind = 'signed'")).toBe(1);
      expect(h.database.count("messaging_prekeys", "kind = 'kyber_last_resort'")).toBe(1);

      const row = h.database.db
        .prepare("SELECT org_id, user_id, identity_key FROM messaging_devices")
        .get() as { org_id: string; user_id: string; identity_key: string };
      expect(row).toEqual({ org_id: ORG_A, user_id: ALICE, identity_key: request.identityKey });
    });

    it("stores keys exactly as uploaded", async () => {
      const request = registration({ oneTime: 2, kyberOneTime: 1 });
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 2, kyberOneTime: 1 });
      const rows = h.database.db
        .prepare("SELECT kind, key_id, public_key, signature FROM messaging_prekeys ORDER BY kind, key_id")
        .all() as Array<{ kind: string; key_id: number; public_key: string; signature: string | null }>;
      expect(rows).toEqual([
        {
          kind: "kyber_last_resort",
          key_id: LAST_RESORT_KEY_ID,
          public_key: request.kyberLastResortPreKey.publicKey,
          signature: request.kyberLastResortPreKey.signature,
        },
        {
          kind: "kyber_one_time",
          key_id: 1,
          public_key: request.kyberOneTimePreKeys[0]!.publicKey,
          signature: request.kyberOneTimePreKeys[0]!.signature,
        },
        { kind: "one_time", key_id: 1, public_key: request.oneTimePreKeys[0]!.publicKey, signature: null },
        { kind: "one_time", key_id: 2, public_key: request.oneTimePreKeys[1]!.publicKey, signature: null },
        {
          kind: "signed",
          key_id: SIGNED_PREKEY_ID,
          public_key: request.signedPreKey.publicKey,
          signature: request.signedPreKey.signature,
        },
      ]);
    });

    it("accepts a device with no one-time keys yet", async () => {
      const res = await h.call("POST", devicesPath(), ALICE, registration({ oneTime: 0, kyberOneTime: 0 }));
      expect(res.status).toBe(201);
      const body = await json<Envelope<RegisterDeviceResponse>>(res);
      expect(body.data.prekeys).toEqual({ oneTime: 0, kyberOneTime: 0 });
    });

    it("records device.registered in the audit trail, without key material", async () => {
      const request = registration();
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);

      const events = h.database.db
        .prepare("SELECT type, source, actor_id, org_id, subject_kind, subject_id, payload FROM events_event_log")
        .all() as Array<Record<string, string>>;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "device.registered",
        source: "messaging-worker",
        actor_id: ALICE,
        org_id: ORG_A,
        subject_kind: "device",
        subject_id: device.uuid,
      });
      const audit = h.database.db
        .prepare("SELECT category, event_type, description FROM events_audit_entries")
        .all() as Array<Record<string, string>>;
      expect(audit).toEqual([
        { category: "messaging", event_type: "device.registered", description: "Device registered: Chrome on Mac" },
      ]);

      // Nothing that was uploaded as a key may appear anywhere in the trail.
      const trail = JSON.stringify(
        h.database.db.prepare("SELECT * FROM events_event_log").all().concat(
          h.database.db.prepare("SELECT * FROM events_audit_entries").all(),
        ),
      );
      for (const key of [
        request.identityKey,
        request.signedPreKey.publicKey,
        request.signedPreKey.signature,
        request.kyberLastResortPreKey.publicKey,
        request.oneTimePreKeys[0]!.publicKey,
        request.kyberOneTimePreKeys[0]!.publicKey,
      ]) {
        expect(trail).not.toContain(key);
      }
    });

    it("needs the actor the edge forwards", async () => {
      const res = await h.call("POST", devicesPath(), null, registration());
      expect(res.status).toBe(401);
      expect((await json<ErrorBody>(res)).error.code).toBe("unauthenticated");
      expect(h.database.count("messaging_devices")).toBe(0);
    });

    it("answers 404 to someone who is not a member of the workspace", async () => {
      const res = await h.call("POST", devicesPath(), CAROL, registration());
      expect(res.status).toBe(404);
      expect((await json<ErrorBody>(res)).error.code).toBe("not_found");
      expect(h.database.count("messaging_devices")).toBe(0);
      expect(h.database.count("messaging_prekeys")).toBe(0);
    });

    it("answers 404 for an organization id that is not one", async () => {
      const res = await h.call("POST", devicesPath("org_nope"), ALICE, registration());
      expect(res.status).toBe(404);
    });

    it("refuses an API key: devices belong to people", async () => {
      h.directory.add(ORG_A, "sp_robot", "admin");
      const res = await h.call("POST", devicesPath(), "sp_robot", registration(), "service_principal");
      expect(res.status).toBe(403);
      expect((await json<ErrorBody>(res)).error.code).toBe("forbidden");
      expect(h.database.count("messaging_devices")).toBe(0);
    });

    it("lets every organization role register", async () => {
      const roles = ["owner", "admin", "builder", "viewer", "billing_admin"];
      for (const [i, role] of roles.entries()) {
        const user = `usr_${String(i).padStart(32, "0")}`;
        h.directory.add(ORG_A, user, role);
        const res = await h.call("POST", devicesPath(), user, registration({ identity: 50 + i }));
        expect([role, res.status]).toEqual([role, 201]);
      }
    });

    it("answers 404 when membership cannot be established", async () => {
      h.env.MEMBERSHIP_WORKER = failingFetcher();
      const res = await h.call("POST", devicesPath(), ALICE, registration());
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_devices")).toBe(0);
    });

    it("answers 503 when a binding is missing", async () => {
      delete h.env.PLATFORM_DB;
      const res = await h.call("POST", devicesPath(), ALICE, registration());
      expect(res.status).toBe(503);
    });

    it("rejects methods the route does not have", async () => {
      const res = await h.call("PATCH", devicesPath(), ALICE, {});
      expect(res.status).toBe(405);
    });
  });

  // ── One identity key per member ───────────────────────────

  describe("the identity-key rule", () => {
    it("accepts a second device that carries the member's identity key", async () => {
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Laptop" });
      const res = await h.call("POST", devicesPath(), ALICE, registration({ identity: 1, name: "Phone" }));
      expect(res.status).toBe(201);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(2);
    });

    it("refuses a second device with a different identity key, and stores nothing", async () => {
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
      const before = h.database.count("messaging_prekeys");

      const res = await h.call("POST", devicesPath(), ALICE, registration({ identity: 2 }));
      expect(res.status).toBe(409);
      const body = await json<ErrorBody>(res);
      expect(body.error.code).toBe("identity_key_mismatch");
      expect(body.error.message).toContain("replaceIdentity");

      expect(h.database.count("messaging_devices")).toBe(1);
      // The refused device's keys were not written either: no orphans.
      expect(h.database.count("messaging_prekeys")).toBe(before);
    });

    it("replaceIdentity revokes the member's other devices and registers the new one", async () => {
      const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Laptop" });
      const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Phone" });
      const bobs = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 9 });

      const res = await h.call(
        "POST",
        devicesPath(),
        ALICE,
        registration({ identity: 2, name: "New browser", replaceIdentity: true }),
      );
      expect(res.status).toBe(201);
      const body = await json<Envelope<RegisterDeviceResponse>>(res);
      expect([...body.data.revokedDeviceIds].sort()).toEqual([laptop.id, phone.id].sort());
      expect(body.data.device.identityKey).toBe(ecKey(2));

      const active = h.database.db
        .prepare("SELECT id FROM messaging_devices WHERE user_id = ? AND revoked_at IS NULL")
        .all(ALICE) as Array<{ id: string }>;
      expect(active).toHaveLength(1);
      // The revoked devices' public keys are gone; Bob's are untouched.
      expect(h.database.count("messaging_prekeys", `device_id = '${laptop.uuid}'`)).toBe(0);
      expect(h.database.count("messaging_prekeys", `device_id = '${phone.uuid}'`)).toBe(0);
      expect(h.database.count("messaging_prekeys", `device_id = '${bobs.uuid}'`)).toBe(12);
      expect(h.database.count("messaging_devices", `id = '${bobs.uuid}' AND revoked_at IS NULL`)).toBe(1);

      const revoked = h.database.db
        .prepare("SELECT subject_id FROM events_event_log WHERE type = 'device.revoked' ORDER BY subject_id")
        .all() as Array<{ subject_id: string }>;
      expect(revoked.map((r) => r.subject_id)).toEqual([laptop.uuid, phone.uuid].sort());
    });

    it("replaceIdentity on a first device is just a registration", async () => {
      const res = await h.call("POST", devicesPath(), ALICE, registration({ replaceIdentity: true }));
      expect(res.status).toBe(201);
      expect((await json<Envelope<RegisterDeviceResponse>>(res)).data.revokedDeviceIds).toEqual([]);
    });

    it("a revoked device no longer pins the identity key", async () => {
      const first = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
      expect((await h.call("DELETE", `${devicesPath()}/${first.id}`, ALICE)).status).toBe(200);
      const res = await h.call("POST", devicesPath(), ALICE, registration({ identity: 2 }));
      expect(res.status).toBe(201);
    });

    it("is per member and per workspace", async () => {
      h.directory.add(ORG_B, ALICE, "builder");
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
      // Another member with another key in the same workspace: fine.
      expect((await h.call("POST", devicesPath(), BOB, registration({ identity: 2 }))).status).toBe(201);
      // The same person with another key in another workspace: fine.
      expect((await h.call("POST", devicesPath(ORG_B_PUBLIC), ALICE, registration({ identity: 3 }))).status).toBe(201);
    });

    it("lets exactly one of two racing first registrations with different identity keys win", async () => {
      h.close();
      h = createHarness({ jitter: true });
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) => h.call("POST", devicesPath(), ALICE, registration({ identity: 10 + i }))),
      );
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
      expect(h.database.count("messaging_devices")).toBe(1);
      // Only the winner's keys exist.
      expect(h.database.count("messaging_prekeys")).toBe(12);
    });

    it("caps a member's active devices", async () => {
      for (let i = 0; i < MESSAGING_LIMITS.maxActiveDevicesPerMember; i++) {
        await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: `Device ${i}` });
      }
      const res = await h.call("POST", devicesPath(), ALICE, registration({ identity: 1 }));
      expect(res.status).toBe(409);
      expect((await json<ErrorBody>(res)).error.code).toBe("device_limit_reached");
      expect(h.database.count("messaging_devices")).toBe(MESSAGING_LIMITS.maxActiveDevicesPerMember);
    });
  });

  // ── Listing ───────────────────────────────────────────────

  describe("GET /devices", () => {
    it("lists the caller's own active devices, oldest first, and nobody else's", async () => {
      h.directory.add(ORG_B, ALICE, "builder");
      const laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Laptop" });
      const phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Phone" });
      const gone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Old tablet" });
      await h.call("DELETE", `${devicesPath()}/${gone.id}`, ALICE);
      await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob's" });
      await registerDevice(h, ALICE, ORG_B_PUBLIC, { identity: 1, name: "Other workspace" });

      const res = await h.call("GET", devicesPath(), ALICE);
      expect(res.status).toBe(200);
      const body = await json<Envelope<ListDevicesResponse>>(res);
      expect(body.data.devices.map((d: PublicDevice) => d.id).sort()).toEqual([laptop.id, phone.id].sort());
      expect(body.data.devices.map((d: PublicDevice) => d.name).sort()).toEqual(["Laptop", "Phone"]);
    });

    it("is empty for a member with no devices", async () => {
      const body = await json<Envelope<ListDevicesResponse>>(await h.call("GET", devicesPath(), ALICE));
      expect(body.data.devices).toEqual([]);
    });

    it("answers 404 to a non-member", async () => {
      await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("GET", devicesPath(), CAROL);
      expect(res.status).toBe(404);
    });
  });

  // ── Revocation ────────────────────────────────────────────

  describe("DELETE /devices/{dev}", () => {
    it("revokes softly: the row stays, the keys go, the event is recorded", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("DELETE", `${devicesPath()}/${device.id}`, ALICE);
      expect(res.status).toBe(200);
      const body = await json<Envelope<RevokeDeviceResponse>>(res);
      expect(body.data.device.id).toBe(device.id);
      expect(body.data.device.revokedAt).not.toBeNull();

      expect(h.database.count("messaging_devices")).toBe(1);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(0);
      expect(h.database.count("messaging_prekeys")).toBe(0);
      expect(h.database.count("events_event_log", "type = 'device.revoked'")).toBe(1);
    });

    it("is idempotent: a second revoke answers the same and records nothing new", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const first = await json<Envelope<RevokeDeviceResponse>>(
        await h.call("DELETE", `${devicesPath()}/${device.id}`, ALICE),
      );
      await new Promise((done) => setTimeout(done, 5));
      const again = await h.call("DELETE", `${devicesPath()}/${device.id}`, ALICE);
      expect(again.status).toBe(200);
      const second = await json<Envelope<RevokeDeviceResponse>>(again);
      expect(second.data.device.revokedAt).toBe(first.data.device.revokedAt);
      expect(h.database.count("events_event_log", "type = 'device.revoked'")).toBe(1);
    });

    it("does not let another member revoke the device", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("DELETE", `${devicesPath()}/${device.id}`, BOB);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(1);
      expect(h.database.count("messaging_prekeys")).toBe(12);
      expect(h.database.count("events_event_log", "type = 'device.revoked'")).toBe(0);
    });

    it("does not let the owner revoke it through another workspace", async () => {
      h.directory.add(ORG_B, ALICE, "builder");
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("DELETE", `${devicesPath(ORG_B_PUBLIC)}/${device.id}`, ALICE);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(1);
    });

    it("answers 404 for an unknown or malformed device id", async () => {
      expect((await h.call("DELETE", `${devicesPath()}/dev_${"0".repeat(32)}`, ALICE)).status).toBe(404);
      expect((await h.call("DELETE", `${devicesPath()}/not-a-device`, ALICE)).status).toBe(404);
    });

    it("answers 404 to a non-member, and leaves the device alone", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("DELETE", `${devicesPath()}/${device.id}`, CAROL);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(1);
    });
  });

  // ── Replenish and count ───────────────────────────────────

  describe("PUT /devices/{dev}/prekeys and GET …/prekeys/count", () => {
    const moreKeys = (first: number, n: number) => ({
      oneTimePreKeys: Array.from({ length: n }, (_, i) => ({ keyId: first + i, publicKey: ecKey(2000 + first + i) })),
      kyberOneTimePreKeys: Array.from({ length: n }, (_, i) => ({
        keyId: first + i,
        publicKey: kyberKey(6000 + first + i),
        signature: signature(6000 + first + i),
      })),
    });

    it("counts what is left", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 7, kyberOneTime: 3 });
      const res = await h.call("GET", `${devicesPath()}/${device.id}/prekeys/count`, ALICE);
      expect(res.status).toBe(200);
      expect((await json<Envelope<PreKeyCountResponse>>(res)).data.prekeys).toEqual({ oneTime: 7, kyberOneTime: 3 });
    });

    it("HD-9: stores at most 500 unused one-time keys of each kind, however many are uploaded", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 5, kyberOneTime: 5 });
      let last = { oneTime: 0, kyberOneTime: 0 };
      for (let upload = 0; upload < 4; upload++) {
        const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, moreKeys(1000 + upload * 200, 200));
        expect(res.status).toBe(200);
        last = (await json<Envelope<ReplenishPreKeysResponse>>(res)).data.prekeys;
      }
      // 5 + 4 x 200 were offered; 500 of each kind are kept.
      expect(last).toEqual({ oneTime: MESSAGING_LIMITS.maxStoredOneTimePreKeys, kyberOneTime: MESSAGING_LIMITS.maxStoredOneTimePreKeys });
      expect(MESSAGING_LIMITS.maxStoredOneTimePreKeys).toBe(500);
      expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind = 'one_time' AND consumed_at IS NULL`)).toBe(500);
      expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind = 'kyber_one_time' AND consumed_at IS NULL`)).toBe(500);
      // The signed and last-resort keys are not one-time keys and are untouched.
      expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind IN ('signed', 'kyber_last_resort')`)).toBe(2);
    });

    it("HD-9: parallel uploads cannot pass the cap between them, and another device's keys do not count", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 100, kyberOneTime: 100 });
      const other = await registerDevice(h, BOB, ORG_A_PUBLIC, { oneTime: 100, kyberOneTime: 100, identity: 2 });
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, moreKeys(5000 + i * 200, 200))),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind = 'one_time'`)).toBe(500);
      expect(h.database.count("messaging_prekeys", `device_id = '${device.uuid}' AND kind = 'kyber_one_time'`)).toBe(500);
      expect(h.database.count("messaging_prekeys", `device_id = '${other.uuid}' AND kind = 'one_time'`)).toBe(100);
    });

    it("adds one-time keys of both kinds and answers with the new counts", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 5, kyberOneTime: 5 });
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, moreKeys(100, 95));
      expect(res.status).toBe(200);
      expect((await json<Envelope<ReplenishPreKeysResponse>>(res)).data.prekeys).toEqual({
        oneTime: 100,
        kyberOneTime: 100,
      });

      const count = await h.call("GET", `${devicesPath()}/${device.id}/prekeys/count`, ALICE);
      expect((await json<Envelope<PreKeyCountResponse>>(count)).data.prekeys).toEqual({
        oneTime: 100,
        kyberOneTime: 100,
      });
    });

    it("rotates the signed prekey and the last-resort key: one current key of each", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, {
        signedPreKey: { keyId: 7002, publicKey: ecKey(301), signature: signature(301) },
        kyberLastResortPreKey: { keyId: 9002, publicKey: kyberKey(302), signature: signature(302) },
      });
      expect(res.status).toBe(200);

      const rows = h.database.db
        .prepare(
          "SELECT kind, key_id, public_key FROM messaging_prekeys WHERE kind IN ('signed','kyber_last_resort') ORDER BY kind",
        )
        .all() as Array<{ kind: string; key_id: number; public_key: string }>;
      expect(rows).toEqual([
        { kind: "kyber_last_resort", key_id: 9002, public_key: kyberKey(302) },
        { kind: "signed", key_id: 7002, public_key: ecKey(301) },
      ]);
      // One-time keys were not touched.
      expect(h.database.count("messaging_prekeys", "kind IN ('one_time','kyber_one_time')")).toBe(10);
    });

    it("does not let another member upload keys for the device", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const before = h.database.count("messaging_prekeys");
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, BOB, {
        ...moreKeys(100, 3),
        signedPreKey: { keyId: 7002, publicKey: ecKey(666), signature: signature(666) },
      });
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_prekeys")).toBe(before);
      // Alice's signed prekey is still hers.
      const signed = h.database.db
        .prepare("SELECT key_id FROM messaging_prekeys WHERE kind = 'signed'")
        .all() as Array<{ key_id: number }>;
      expect(signed).toEqual([{ key_id: SIGNED_PREKEY_ID }]);
    });

    it("does not let another member read the count", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("GET", `${devicesPath()}/${device.id}/prekeys/count`, BOB);
      expect(res.status).toBe(404);
    });

    it("answers 404 for a revoked device", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      await h.call("DELETE", `${devicesPath()}/${device.id}`, ALICE);
      expect((await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, moreKeys(100, 2))).status).toBe(404);
      expect((await h.call("GET", `${devicesPath()}/${device.id}/prekeys/count`, ALICE)).status).toBe(404);
      expect(h.database.count("messaging_prekeys")).toBe(0);
    });

    it("refuses a reused key id and stores none of the upload", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 5, kyberOneTime: 5, firstKeyId: 1 });
      const before = h.database.count("messaging_prekeys");
      // Ids 4 and 5 exist already; 6 and 7 are new. All or nothing.
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, {
        oneTimePreKeys: [4, 5, 6, 7].map((keyId) => ({ keyId, publicKey: ecKey(3000 + keyId) })),
        signedPreKey: { keyId: 7002, publicKey: ecKey(301), signature: signature(301) },
      });
      expect(res.status).toBe(409);
      expect((await json<ErrorBody>(res)).error.code).toBe("prekey_id_conflict");
      expect(h.database.count("messaging_prekeys")).toBe(before);
      // The signed prekey rotation in the same upload was rolled back too.
      const signed = h.database.db
        .prepare("SELECT key_id FROM messaging_prekeys WHERE kind = 'signed'")
        .all() as Array<{ key_id: number }>;
      expect(signed).toEqual([{ key_id: SIGNED_PREKEY_ID }]);
    });

    it("refuses a key id that was already consumed", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC, { oneTime: 1, kyberOneTime: 0 });
      await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);
      expect(h.database.count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(1);
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, {
        oneTimePreKeys: [{ keyId: 1, publicKey: ecKey(4000) }],
      });
      expect(res.status).toBe(409);
    });

    it("needs something to upload", async () => {
      const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
      const res = await h.call("PUT", `${devicesPath()}/${device.id}/prekeys`, ALICE, {});
      expect(res.status).toBe(422);
      expect((await json<ErrorBody>(res)).error.code).toBe("validation_failed");
    });
  });
});
