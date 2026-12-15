import type { MeshCredential, OfflinePackResponse } from "@saas/contracts/messaging";
import { ALICE, BOB, CAROL, ORG_A_PUBLIC, ORG_B_PUBLIC, createHarness, json, registerDevice, type Harness } from "./helpers";

// up-mesh MS-4: mesh credentials and the offline pack.

interface Envelope<T> {
  data: T;
}
interface ErrorBody {
  error: { code: string };
}

const credentialPath = (dev: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/devices/${dev}/mesh-credential`;
const packPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/mesh/offline-pack`;
const linkKey = (seed = 1) => Buffer.from(new Uint8Array(32).fill(seed)).toString("base64");

async function signingKey(): Promise<{ secret: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  return { secret: Buffer.from(pkcs8).toString("base64"), publicKey: pair.publicKey };
}

async function verifies(publicKey: CryptoKey, payload: string, signature: string): Promise<boolean> {
  return crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(payload),
  );
}

describe("MS-4: mesh credentials", () => {
  let h: Harness;
  let key: { secret: string; publicKey: CryptoKey };
  beforeEach(async () => {
    h = createHarness();
    key = await signingKey();
    h.env.MESH_SIGNING_KEY = key.secret;
  });
  afterEach(() => h.close());

  it("issues a credential the environment's key signed, naming the device, its identity key and link key", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const res = await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey(7) });
    expect(res.status).toBe(200);
    const { data } = await json<Envelope<MeshCredential>>(res);

    expect(await verifies(key.publicKey, data.payload, data.signature)).toBe(true);
    const claims = JSON.parse(Buffer.from(data.payload, "base64url").toString("utf8"));
    expect(claims).toEqual(data.claims);
    expect(claims).toMatchObject({ v: 1, org: ORG_A_PUBLIC, user: ALICE, device: dev.id, linkKey: linkKey(7) });
    expect(claims.exp - claims.iat).toBe(14 * 86_400);
    expect(typeof claims.identityKey).toBe("string");

    // A forged claim does not verify.
    const forged = Buffer.from(JSON.stringify({ ...claims, org: ORG_B_PUBLIC })).toString("base64url");
    expect(await verifies(key.publicKey, forged, data.signature)).toBe(false);

    expect(h.database.count("messaging_mesh_credentials")).toBe(1);
  });

  it("re-issuing replaces the row with the new link key", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey(1) });
    const res = await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey(2) });
    expect(res.status).toBe(200);
    expect(h.database.count("messaging_mesh_credentials")).toBe(1);
    expect((await json<Envelope<MeshCredential>>(res)).data.claims.linkKey).toBe(linkKey(2));
  });

  it("refuses a link key that is not 32 bytes of base64", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    for (const bad of [undefined, "", "not base64!", Buffer.alloc(31).toString("base64"), Buffer.alloc(33).toString("base64")]) {
      const res = await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: bad });
      expect(res.status).toBe(422);
    }
  });

  it("only the owner of an active device gets its credential", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const asBob = await h.call("POST", credentialPath(alice.id), BOB, { linkKey: linkKey() });
    expect(asBob.status).toBe(404);

    const revoke = await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${alice.id}`, ALICE);
    expect(revoke.status).toBeLessThan(300);
    const revoked = await h.call("POST", credentialPath(alice.id), ALICE, { linkKey: linkKey() });
    expect(revoked.status).toBe(404);
    expect(h.database.count("messaging_mesh_credentials")).toBe(0);
  });

  it("answers 503 mesh_unavailable when the environment has no (valid) signing key", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    for (const secret of [undefined, "", "bm90IGEga2V5"]) {
      if (secret === undefined) delete h.env.MESH_SIGNING_KEY;
      else h.env.MESH_SIGNING_KEY = secret;
      const res = await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey() });
      expect(res.status).toBe(503);
      expect((await json<ErrorBody>(res)).error.code).toBe("mesh_unavailable");
      const pack = await h.call("GET", packPath(), ALICE);
      expect(pack.status).toBe(503);
    }
  });
});

describe("MS-4: the offline pack", () => {
  let h: Harness;
  let key: { secret: string; publicKey: CryptoKey };
  beforeEach(async () => {
    h = createHarness();
    key = await signingKey();
    h.env.MESH_SIGNING_KEY = key.secret;
  });
  afterEach(() => h.close());

  it("lists every active device's static keys and spends no one-time prekey", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    await registerDevice(h, CAROL, ORG_B_PUBLIC, { identity: 3 });
    const unconsumed = h.database.count("messaging_prekeys", "consumed_at IS NULL");

    const res = await h.call("GET", packPath(), ALICE);
    expect(res.status).toBe(200);
    const { data } = await json<Envelope<OfflinePackResponse>>(res);

    expect(data.org).toBe(ORG_A_PUBLIC);
    expect(data.devices.map((d) => d.deviceId).sort()).toEqual([alice.id, bob.id].sort());
    for (const device of data.devices) {
      expect(device.signedPreKey.publicKey).toBeTruthy();
      expect(device.kyberLastResortPreKey.publicKey).toBeTruthy();
      expect(device).not.toHaveProperty("oneTimePreKey");
    }
    expect(h.database.count("messaging_prekeys", "consumed_at IS NULL")).toBe(unconsumed);
    expect(data.signingKeys).toHaveLength(1);
    expect(data.revocations.claims.devices).toEqual([]);
    expect(await verifies(key.publicKey, data.revocations.payload, data.revocations.signature)).toBe(true);
  });

  it("the signing key in the pack verifies credentials, and its id is the one they name", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const cred = (await json<Envelope<MeshCredential>>(await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey() }))).data;
    const pack = (await json<Envelope<OfflinePackResponse>>(await h.call("GET", packPath(), BOB))).data;
    const [signing] = pack.signingKeys;
    expect(signing!.keyId).toBe(cred.claims.kid);
    const imported = await crypto.subtle.importKey("raw", Buffer.from(signing!.publicKey, "base64"), { name: "Ed25519" }, false, ["verify"]);
    expect(await verifies(imported, cred.payload, cred.signature)).toBe(true);
  });

  it("names a revoked device in the signed revocation list and leaves it out of the devices", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${bob.id}`, BOB);

    const { data } = await json<Envelope<OfflinePackResponse>>(await h.call("GET", packPath(), ALICE));
    expect(data.devices.map((d) => d.deviceId)).toEqual([alice.id]);
    expect(data.revocations.claims).toMatchObject({ v: 1, org: ORG_A_PUBLIC, devices: [bob.id] });
    const claims = JSON.parse(Buffer.from(data.revocations.payload, "base64url").toString("utf8"));
    expect(claims).toEqual(data.revocations.claims);
  });

  it("a non-member gets nothing", async () => {
    await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const res = await h.call("GET", packPath(), CAROL);
    expect([403, 404]).toContain(res.status);
  });

  it("account deletion takes the member's credentials with it", async () => {
    const dev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    await h.call("POST", credentialPath(dev.id), ALICE, { linkKey: linkKey() });
    expect(h.database.count("messaging_mesh_credentials")).toBe(1);
    const res = await h.call("DELETE", "/v1/me/messaging-data", ALICE);
    expect(res.status).toBeLessThan(300);
    expect(h.database.count("messaging_mesh_credentials")).toBe(0);
  });
});
