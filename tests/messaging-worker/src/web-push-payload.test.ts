import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { MAX_WEB_PUSH_PAYLOAD_BYTES, encryptWebPushPayload } from "../../../apps/messaging-worker/src/web-push-payload.js";

// up-calls CL-4: the one Web Push that carries a payload. Checked two ways:
// against the worked example in RFC 8291 (section 5 and appendix A), byte for
// byte, and by opening a message the way a browser would, with Node's own
// crypto and the receiver's private key.

const b64u = (bytes: Uint8Array | Buffer) => Buffer.from(bytes).toString("base64url");
const raw = (text: string) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ""), "base64url"));

// RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
         mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
         pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`,
};

async function importPair(publicRaw: Uint8Array, privateRaw: Uint8Array): Promise<CryptoKeyPair> {
  const jwk = { kty: "EC", crv: "P-256", x: b64u(publicRaw.subarray(1, 33)), y: b64u(publicRaw.subarray(33, 65)) };
  return {
    publicKey: await crypto.subtle.importKey("jwk", { ...jwk }, { name: "ECDH", namedCurve: "P-256" }, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: b64u(privateRaw) }, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
  };
}

/** Open an aes128gcm push the way the receiving browser does (RFC 8291 section 4, RFC 8188). */
function open(body: Uint8Array, receiver: { publicKey: Uint8Array; privateKey: Uint8Array; auth: Uint8Array }): Buffer {
  const salt = body.subarray(0, 16);
  const idLength = body[20]!;
  const asPublic = body.subarray(21, 21 + idLength);
  const sealed = body.subarray(21 + idLength);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(receiver.privateKey));
  const shared = ecdh.computeSecret(Buffer.from(asPublic));
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(receiver.publicKey), Buffer.from(asPublic)]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, receiver.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(Buffer.from(sealed.subarray(sealed.length - 16)));
  const padded = Buffer.concat([decipher.update(Buffer.from(sealed.subarray(0, sealed.length - 16))), decipher.final()]);
  // Strip the padding: zeros, then the 0x02 that ends the last record.
  let end = padded.length - 1;
  while (padded[end] === 0) end--;
  if (padded[end] !== 0x02) throw new Error("not the last record");
  return padded.subarray(0, end);
}

describe("up-calls CL-4: a Web Push with a payload (RFC 8291)", () => {
  it("reproduces the RFC's example byte for byte", async () => {
    const body = await encryptWebPushPayload(
      new TextEncoder().encode(RFC.plaintext),
      { p256dh: RFC.uaPublic.replace(/\s+/g, ""), auth: RFC.authSecret },
      { keyPair: await importPair(raw(RFC.asPublic), raw(RFC.asPrivate)), salt: new Uint8Array(raw(RFC.salt)) as Uint8Array<ArrayBuffer> },
    );
    expect(b64u(body)).toBe(RFC.body.replace(/\s+/g, ""));
    // The header the RFC names: the salt, a record size of 4096, and the sender's public key.
    expect(body.length).toBe(86 + new TextEncoder().encode(RFC.plaintext).length + 1 + 16);
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096);
  });

  it("with a fresh key and salt, opens with the receiver's private key and nothing else", async () => {
    const receiver = createECDH("prime256v1");
    receiver.generateKeys();
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const keys = { p256dh: b64u(receiver.getPublicKey()), auth: b64u(auth) };
    const payload = new TextEncoder().encode('{"up":"call"}');
    const first = await encryptWebPushPayload(payload, keys);
    const second = await encryptWebPushPayload(payload, keys);
    const mine = { publicKey: receiver.getPublicKey(), privateKey: receiver.getPrivateKey(), auth };
    expect(open(first, mine).toString("utf8")).toBe('{"up":"call"}');
    expect(open(second, mine).toString("utf8")).toBe('{"up":"call"}');
    // Never the same bytes twice, and never the payload in the clear.
    expect(b64u(first)).not.toBe(b64u(second));
    expect(Buffer.from(first).toString("latin1")).not.toContain("call");

    const stranger = createECDH("prime256v1");
    stranger.generateKeys();
    expect(() => open(first, { publicKey: receiver.getPublicKey(), privateKey: stranger.getPrivateKey(), auth })).toThrow();
    expect(() => open(first, { ...mine, auth: crypto.getRandomValues(new Uint8Array(16)) })).toThrow();
    const flipped = Uint8Array.from(first);
    flipped[flipped.length - 20] = flipped[flipped.length - 20]! ^ 1;
    expect(() => open(flipped, mine)).toThrow();
  });

  it("refuses subscription keys that are not what a browser gives, and a payload too large for one record", async () => {
    const good = { p256dh: RFC.uaPublic.replace(/\s+/g, ""), auth: RFC.authSecret };
    const payload = new Uint8Array(4);
    await expect(encryptWebPushPayload(payload, { ...good, auth: "AAAA" })).rejects.toThrow("bad subscription keys");
    await expect(encryptWebPushPayload(payload, { ...good, p256dh: b64u(new Uint8Array(65)) })).rejects.toThrow("bad subscription keys");
    await expect(encryptWebPushPayload(payload, { ...good, p256dh: "AAAA" })).rejects.toThrow("bad subscription keys");
    await expect(encryptWebPushPayload(new Uint8Array(MAX_WEB_PUSH_PAYLOAD_BYTES + 1), good)).rejects.toThrow("too large");
  });
});
