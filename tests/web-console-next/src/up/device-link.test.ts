import {
  formatLinkQrPayload,
  generateLinkKeyPair,
  parseLinkCodeInput,
  unwrapIdentityFromLink,
  wrapIdentityForLink,
} from "@web-console-next/lib/up/device-link";

describe("UP4 device-link crypto and code parsing", () => {
  it("parses raw, dashed, and QR-prefixed linking codes", () => {
    expect(parseLinkCodeInput("ABCD-EFGH")).toBe("ABCD-EFGH");
    expect(parseLinkCodeInput("abcdefgh")).toBe("ABCD-EFGH");
    expect(parseLinkCodeInput("  up-link:v1:2345-6789  ")).toBe("2345-6789");
    expect(formatLinkQrPayload("2345-6789")).toBe("up-link:v1:2345-6789");
    // Ambiguous characters (0, O, 1, I) and wrong lengths are rejected.
    expect(parseLinkCodeInput("0000-1111")).toBeNull();
    expect(parseLinkCodeInput("SHORT")).toBeNull();
  });

  it("wraps and unwraps an identity key pair via ECDH + HKDF + AES-GCM and rejects tampering or wrong context", async () => {
    const linking = await generateLinkKeyPair();
    const secret = crypto.getRandomValues(new Uint8Array(67));
    const orgId = "org_0000000000000000000000000000c0de";
    const userId = "usr_000000000000000000000000000000aa";
    const code = "2345-6789";

    const wrapped = await wrapIdentityForLink({
      identityKeyPair: secret,
      peerPublicKeyBase64: linking.publicKeyBase64,
      orgId,
      userId,
      code,
    });

    const unwrapped = await unwrapIdentityFromLink({
      privateKey: linking.privateKey,
      approverPublicKeyBase64: wrapped.approverEphemeralPublicKey,
      wrappedIdentityBase64: wrapped.wrappedIdentity,
      orgId,
      userId,
      code,
    });
    expect(unwrapped).toEqual(secret);

    // Wrong code fails decryption (bound in HKDF info + AES-GCM AAD).
    await expect(
      unwrapIdentityFromLink({
        privateKey: linking.privateKey,
        approverPublicKeyBase64: wrapped.approverEphemeralPublicKey,
        wrappedIdentityBase64: wrapped.wrappedIdentity,
        orgId,
        userId,
        code: "9999-8888",
      }),
    ).rejects.toThrow();

    // Wrong user fails decryption.
    await expect(
      unwrapIdentityFromLink({
        privateKey: linking.privateKey,
        approverPublicKeyBase64: wrapped.approverEphemeralPublicKey,
        wrappedIdentityBase64: wrapped.wrappedIdentity,
        orgId,
        userId: "usr_000000000000000000000000000000b1",
        code,
      }),
    ).rejects.toThrow();
  });
});
