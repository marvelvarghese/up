import { MESSAGING_ERROR_CODES, MESSAGING_LIMITS, ORGANIZATION_ACTIONS } from "@saas/contracts";
import type { PreKeyBundle, RegisterDeviceRequest } from "@saas/contracts/messaging";

describe("contracts: messaging", () => {
  it("states the key sizes libsignal produces", () => {
    // 0x05 type byte + 32 bytes; 0x08 type byte + 1568 bytes; 64-byte signatures.
    expect(MESSAGING_LIMITS.identityKeyBytes).toBe(33);
    expect(MESSAGING_LIMITS.ecPublicKeyBytes).toBe(33);
    expect(MESSAGING_LIMITS.kyberPublicKeyBytes).toBe(1569);
    expect(MESSAGING_LIMITS.signatureBytes).toBe(64);
  });

  it("states the id ranges and upload limits", () => {
    expect([MESSAGING_LIMITS.minRegistrationId, MESSAGING_LIMITS.maxRegistrationId]).toEqual([1, 16380]);
    expect([MESSAGING_LIMITS.minKeyId, MESSAGING_LIMITS.maxKeyId]).toEqual([1, 2 ** 31 - 1]);
    expect(MESSAGING_LIMITS.maxKeysPerUpload).toBe(200);
    expect(MESSAGING_LIMITS.maxDeviceNameLength).toBe(64);
    expect(MESSAGING_LIMITS.lowOneTimePreKeyThreshold).toBe(20);
  });

  it("names the error codes the surface adds", () => {
    expect(MESSAGING_ERROR_CODES).toEqual({
      IDENTITY_KEY_MISMATCH: "identity_key_mismatch",
      DEVICE_LIMIT_REACHED: "device_limit_reached",
      PREKEY_ID_CONFLICT: "prekey_id_conflict",
    });
  });

  it("lists the policy action every messaging route asks for", () => {
    expect(ORGANIZATION_ACTIONS).toContain("organization.messaging.use");
  });

  it("types a registration and a bundle (compile-time shape)", () => {
    const request: RegisterDeviceRequest = {
      registrationId: 1,
      identityKey: "BQ==",
      name: "Chrome on Mac",
      signedPreKey: { keyId: 1, publicKey: "BQ==", signature: "AA==" },
      kyberLastResortPreKey: { keyId: 1, publicKey: "CA==", signature: "AA==" },
      oneTimePreKeys: [],
      kyberOneTimePreKeys: [],
    };
    const bundle: PreKeyBundle = {
      deviceId: "dev_1",
      registrationId: request.registrationId,
      identityKey: request.identityKey,
      signedPreKey: request.signedPreKey,
      kyberPreKey: { ...request.kyberLastResortPreKey, lastResort: true },
    };
    // The EC one-time key is optional: a drained device still has a bundle.
    expect(bundle.oneTimePreKey).toBeUndefined();
    expect(bundle.kyberPreKey.lastResort).toBe(true);
  });
});
