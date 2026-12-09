import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type { RegisterDeviceRequest } from "@saas/contracts/messaging";
import {
  MAX_BODY_BYTES,
  inspectBase64,
  validateRegisterDevice,
  validateReplenishPreKeys,
} from "@messaging-worker/validation";
import {
  ALICE,
  ORG_A_PUBLIC,
  createHarness,
  ecKey,
  json,
  kyberKey,
  rawBytes,
  registration,
  signature,
  type Harness,
} from "./helpers";

interface ErrorBody {
  error: { code: string; message: string; details: { fields?: Record<string, string[]> }; requestId: string };
}

const devicesPath = `/v1/organizations/${ORG_A_PUBLIC}/devices`;

function fieldsOf(body: unknown): string[] {
  const result = validateRegisterDevice(body);
  return result.ok ? [] : Object.keys(result.fields);
}

/** A valid registration with one thing changed. */
function withChange(change: (r: RegisterDeviceRequest) => void): RegisterDeviceRequest {
  const request = registration({ oneTime: 2, kyberOneTime: 2 });
  change(request);
  return request;
}

describe("inspectBase64", () => {
  it("reports the decoded length and first byte of canonical base64", () => {
    expect(inspectBase64("")).toEqual({ length: 0, firstByte: -1 });
    expect(inspectBase64("BQ==")).toEqual({ length: 1, firstByte: 0x05 });
    expect(inspectBase64(ecKey(1))).toEqual({ length: 33, firstByte: 0x05 });
    expect(inspectBase64(kyberKey(1))).toEqual({ length: 1569, firstByte: 0x08 });
    expect(inspectBase64(signature(1))?.length).toBe(64);
  });

  it("agrees with a real decoder on every length up to 100 bytes", () => {
    for (let n = 1; n <= 100; n++) {
      const encoded = rawBytes(n, n);
      expect(inspectBase64(encoded)).toEqual({ length: n, firstByte: Buffer.from(encoded, "base64")[0] });
    }
  });

  it("refuses anything that is not standard, padded, canonical base64", () => {
    expect(inspectBase64("BQ")).toBeNull(); // unpadded
    expect(inspectBase64("BQ=")).toBeNull(); // wrong padding
    expect(inspectBase64("B-_=")).toBeNull(); // URL-safe alphabet
    expect(inspectBase64("BQ ==")).toBeNull(); // whitespace
    expect(inspectBase64("BQ==\n")).toBeNull();
    expect(inspectBase64("=BQ=")).toBeNull();
    // Non-canonical: the same byte with stray bits set in the last character.
    expect(inspectBase64("BR==")).toBeNull();
    expect(inspectBase64("BQF=")).toBeNull();
    expect(inspectBase64("BQE=")).not.toBeNull();
  });

  it("gives one key exactly one accepted spelling", () => {
    const key = ecKey(7);
    // 33 bytes encode with no padding, so every 44-character string is canonical.
    expect(key).toHaveLength(44);
    expect(key.endsWith("=")).toBe(false);
    const sig = signature(7);
    expect(sig.endsWith("==")).toBe(true);
    const tampered = `${sig.slice(0, 85)}${sig[85] === "A" ? "B" : String.fromCharCode(sig.charCodeAt(85) + 1)}==`;
    // Either it is a different signature or it is refused: never an alias.
    const info = inspectBase64(tampered);
    if (info) expect(Buffer.from(tampered, "base64").equals(Buffer.from(sig, "base64"))).toBe(false);
  });
});

describe("validateRegisterDevice", () => {
  it("accepts a well-formed registration and normalizes it", () => {
    const result = validateRegisterDevice({ ...registration(), name: "  Firefox on Linux  " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name).toBe("Firefox on Linux");
    expect(result.value.replaceIdentity).toBe(false);
  });

  it("accepts the limits themselves", () => {
    const request = registration({ oneTime: MESSAGING_LIMITS.maxKeysPerUpload, kyberOneTime: MESSAGING_LIMITS.maxKeysPerUpload });
    request.registrationId = MESSAGING_LIMITS.maxRegistrationId;
    request.name = "n".repeat(MESSAGING_LIMITS.maxDeviceNameLength);
    request.signedPreKey.keyId = MESSAGING_LIMITS.maxKeyId;
    request.oneTimePreKeys[0]!.keyId = MESSAGING_LIMITS.maxKeyId;
    expect(validateRegisterDevice(request).ok).toBe(true);
    request.registrationId = MESSAGING_LIMITS.minRegistrationId;
    expect(validateRegisterDevice(request).ok).toBe(true);
  });

  it("refuses a body that is not an object", () => {
    for (const body of [null, 42, "x", [], true]) expect(fieldsOf(body)).toEqual(["body"]);
  });

  it.each([
    ["zero", 0],
    ["above 16380", 16381],
    ["negative", -1],
    ["fractional", 12.5],
    ["a string", "1234"],
    ["missing", undefined],
  ])("refuses a registration id that is %s", (_label, value) => {
    expect(fieldsOf(withChange((r) => ((r as { registrationId: unknown }).registrationId = value)))).toEqual([
      "registrationId",
    ]);
  });

  it.each([
    ["32 bytes (no type byte)", rawBytes(32, 1)],
    ["34 bytes", rawBytes(34, 1, 0x05)],
    ["33 bytes behind the wrong type byte", rawBytes(33, 1, 0x06)],
    ["a Kyber key", kyberKey(1)],
    ["hex, not base64", "05".padEnd(66, "a")],
    ["URL-safe base64", ecKey(1).replace(/\+/g, "-").replace(/\//g, "_").replace(/^B/, "-")],
    ["not a string", 5],
    ["empty", ""],
  ])("refuses an identity key that is %s", (_label, value) => {
    expect(fieldsOf(withChange((r) => ((r as { identityKey: unknown }).identityKey = value)))).toEqual(["identityKey"]);
  });

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["65 characters", "n".repeat(65)],
    ["not a string", 7],
  ])("refuses a name that is %s", (_label, value) => {
    expect(fieldsOf(withChange((r) => ((r as { name: unknown }).name = value)))).toEqual(["name"]);
  });

  it("counts a name in characters, not UTF-16 units", () => {
    expect(validateRegisterDevice(withChange((r) => (r.name = "📱".repeat(64)))).ok).toBe(true);
    expect(fieldsOf(withChange((r) => (r.name = "📱".repeat(65))))).toEqual(["name"]);
  });

  it("refuses a signed prekey with a wrong-sized key or signature", () => {
    expect(fieldsOf(withChange((r) => (r.signedPreKey.publicKey = rawBytes(32, 1))))).toEqual(["signedPreKey.publicKey"]);
    expect(fieldsOf(withChange((r) => (r.signedPreKey.signature = rawBytes(63, 1))))).toEqual(["signedPreKey.signature"]);
    expect(fieldsOf(withChange((r) => (r.signedPreKey.signature = rawBytes(65, 1))))).toEqual(["signedPreKey.signature"]);
    expect(fieldsOf(withChange((r) => (r.signedPreKey.keyId = 0)))).toEqual(["signedPreKey.keyId"]);
    expect(fieldsOf(withChange((r) => (r.signedPreKey.keyId = 2 ** 31)))).toEqual(["signedPreKey.keyId"]);
    expect(fieldsOf(withChange((r) => ((r as { signedPreKey: unknown }).signedPreKey = undefined)))).toEqual(["signedPreKey"]);
  });

  it("refuses a Kyber key that is not 1569 bytes behind 0x08", () => {
    expect(fieldsOf(withChange((r) => (r.kyberLastResortPreKey.publicKey = rawBytes(1568, 1, 0x08))))).toEqual([
      "kyberLastResortPreKey.publicKey",
    ]);
    expect(fieldsOf(withChange((r) => (r.kyberLastResortPreKey.publicKey = rawBytes(1570, 1, 0x08))))).toEqual([
      "kyberLastResortPreKey.publicKey",
    ]);
    expect(fieldsOf(withChange((r) => (r.kyberLastResortPreKey.publicKey = rawBytes(1569, 1, 0x05))))).toEqual([
      "kyberLastResortPreKey.publicKey",
    ]);
    expect(fieldsOf(withChange((r) => (r.kyberLastResortPreKey.publicKey = ecKey(1))))).toEqual([
      "kyberLastResortPreKey.publicKey",
    ]);
    expect(fieldsOf(withChange((r) => (r.kyberOneTimePreKeys[1]!.signature = "")))).toEqual([
      "kyberOneTimePreKeys[1].signature",
    ]);
    expect(
      fieldsOf(withChange((r) => delete (r.kyberLastResortPreKey as { signature?: string }).signature)),
    ).toEqual(["kyberLastResortPreKey.signature"]);
  });

  it("names the offending one-time key", () => {
    expect(fieldsOf(withChange((r) => (r.oneTimePreKeys[1]!.publicKey = rawBytes(33, 1, 0x04))))).toEqual([
      "oneTimePreKeys[1].publicKey",
    ]);
    expect(fieldsOf(withChange((r) => (r.oneTimePreKeys[0]!.keyId = -5)))).toEqual(["oneTimePreKeys[0].keyId"]);
    expect(fieldsOf(withChange((r) => ((r.oneTimePreKeys as unknown[])[0] = "key")))).toEqual(["oneTimePreKeys[0]"]);
  });

  it("refuses a repeated key id within one upload", () => {
    expect(fieldsOf(withChange((r) => (r.oneTimePreKeys[1]!.keyId = r.oneTimePreKeys[0]!.keyId)))).toEqual([
      "oneTimePreKeys[1].keyId",
    ]);
    expect(fieldsOf(withChange((r) => (r.kyberOneTimePreKeys[1]!.keyId = r.kyberOneTimePreKeys[0]!.keyId)))).toEqual([
      "kyberOneTimePreKeys[1].keyId",
    ]);
  });

  it("refuses more than 200 keys of a kind", () => {
    const tooMany = registration({ oneTime: MESSAGING_LIMITS.maxKeysPerUpload + 1, kyberOneTime: 0 });
    expect(fieldsOf(tooMany)).toEqual(["oneTimePreKeys"]);
    const tooManyKyber = registration({ oneTime: 0, kyberOneTime: MESSAGING_LIMITS.maxKeysPerUpload + 1 });
    expect(fieldsOf(tooManyKyber)).toEqual(["kyberOneTimePreKeys"]);
  });

  it("refuses key lists that are not arrays", () => {
    expect(fieldsOf(withChange((r) => ((r as { oneTimePreKeys: unknown }).oneTimePreKeys = {})))).toEqual(["oneTimePreKeys"]);
    expect(fieldsOf(withChange((r) => ((r as { kyberOneTimePreKeys: unknown }).kyberOneTimePreKeys = undefined)))).toEqual([
      "kyberOneTimePreKeys",
    ]);
  });

  it("refuses a replaceIdentity that is not a boolean", () => {
    expect(fieldsOf({ ...registration(), replaceIdentity: "yes" })).toEqual(["replaceIdentity"]);
  });

  it("reports several problems at once, but not without bound", () => {
    const broken = registration({ oneTime: 100, kyberOneTime: 0 });
    for (const key of broken.oneTimePreKeys) key.publicKey = "nope";
    const result = validateRegisterDevice({ ...broken, registrationId: 0, name: "" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fields.registrationId).toBeDefined();
    expect(result.fields.name).toBeDefined();
    expect(Object.keys(result.fields).length).toBeLessThanOrEqual(20);
  });
});

describe("validateReplenishPreKeys", () => {
  it("accepts any one part on its own", () => {
    expect(validateReplenishPreKeys({ oneTimePreKeys: [{ keyId: 1, publicKey: ecKey(1) }] }).ok).toBe(true);
    expect(
      validateReplenishPreKeys({ kyberOneTimePreKeys: [{ keyId: 1, publicKey: kyberKey(1), signature: signature(1) }] }).ok,
    ).toBe(true);
    expect(
      validateReplenishPreKeys({ signedPreKey: { keyId: 1, publicKey: ecKey(1), signature: signature(1) } }).ok,
    ).toBe(true);
    expect(
      validateReplenishPreKeys({ kyberLastResortPreKey: { keyId: 1, publicKey: kyberKey(1), signature: signature(1) } }).ok,
    ).toBe(true);
  });

  it("refuses an upload with nothing in it", () => {
    for (const body of [{}, { oneTimePreKeys: [], kyberOneTimePreKeys: [] }]) {
      const result = validateReplenishPreKeys(body);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(Object.keys(result.fields)).toEqual(["body"]);
    }
  });

  it("applies the same size rules as registration", () => {
    const result = validateReplenishPreKeys({
      oneTimePreKeys: [{ keyId: 1, publicKey: kyberKey(1) }],
      kyberOneTimePreKeys: [{ keyId: 1, publicKey: ecKey(1), signature: signature(1) }],
      signedPreKey: { keyId: 1, publicKey: ecKey(1), signature: rawBytes(32, 1) },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.fields).sort()).toEqual([
      "kyberOneTimePreKeys[0].publicKey",
      "oneTimePreKeys[0].publicKey",
      "signedPreKey.signature",
    ]);
  });

  it("refuses more than 200 keys of a kind", () => {
    const keys = Array.from({ length: 201 }, (_, i) => ({ keyId: i + 1, publicKey: ecKey(i) }));
    const result = validateReplenishPreKeys({ oneTimePreKeys: keys });
    expect(result.ok).toBe(false);
  });
});

describe("validation through the routes", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("answers 422 validation_failed with the fields, in the repo's error shape", async () => {
    const res = await h.call("POST", devicesPath, ALICE, withChange((r) => (r.identityKey = rawBytes(32, 1))));
    expect(res.status).toBe(422);
    const body = await json<ErrorBody>(res);
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.requestId).toBe("req_test");
    expect(body.error.details.fields).toEqual({
      identityKey: ["Must be standard padded base64 of exactly 33 bytes"],
    });
    expect(h.database.count("messaging_devices")).toBe(0);
  });

  it("does not echo a rejected key back", async () => {
    const bad = rawBytes(40, 99);
    const res = await h.call("POST", devicesPath, ALICE, withChange((r) => (r.identityKey = bad)));
    expect(await res.text()).not.toContain(bad);
  });

  it("answers 400 for a body that is not JSON", async () => {
    const res = await h.call("POST", devicesPath, ALICE, "{not json");
    expect(res.status).toBe(400);
    expect((await json<ErrorBody>(res)).error.code).toBe("bad_request");
  });

  it("answers 413 for a body larger than the cap, without parsing it", async () => {
    const res = await h.call("POST", devicesPath, ALICE, `{"name":"${"x".repeat(MAX_BODY_BYTES)}"}`);
    expect(res.status).toBe(413);
    expect(h.database.count("messaging_devices")).toBe(0);
  });

  it("fits the largest legitimate registration under the body cap", async () => {
    const request = registration({ oneTime: 200, kyberOneTime: 200 });
    expect(JSON.stringify(request).length).toBeLessThan(MAX_BODY_BYTES);
    const res = await h.call("POST", devicesPath, ALICE, request);
    expect(res.status).toBe(201);
    expect(h.database.count("messaging_prekeys")).toBe(402);
  });

  it("validates before it asks who the caller is, and stores nothing either way", async () => {
    const res = await h.call("PUT", `${devicesPath}/dev_${"0".repeat(32)}/prekeys`, ALICE, {
      oneTimePreKeys: [{ keyId: 0, publicKey: ecKey(1) }],
    });
    expect(res.status).toBe(422);
    expect((await json<ErrorBody>(res)).error.details.fields).toEqual({
      "oneTimePreKeys[0].keyId": ["Must be an integer between 1 and 2147483647"],
    });
  });
});
