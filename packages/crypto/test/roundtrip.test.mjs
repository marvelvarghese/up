// The round trip the UP1 milestone is gated on, run against the real
// WebAssembly module: PQXDH (X3DH with a Kyber prekey) between two fresh
// identities, a double-ratchet exchange in both directions, the state
// surviving export and import, and the safety number agreeing on both sides.
import assert from "node:assert/strict";
import { test } from "node:test";

import { generateKeyPairSync, sign } from "node:crypto";
import {
  CryptoStore,
  NoiseHandshake,
  compareFingerprints,
  ed25519GenerateKeyPair,
  ed25519Sign,
  ed25519Verify,
  libsignalVersion,
  noiseGenerateKeyPair,
  noisePattern,
  pkgDir,
} from "./load.mjs";

const enc = new TextEncoder();
const dec = new TextDecoder();
const now = () => Date.now();

const PREKEY = 3;
const WHISPER = 2;

/** What a server would hold for a device, and hand out as one bundle. */
function publish(store, { oneTime = true } = {}) {
  const signed = store.generateSignedPreKey(now());
  const [lastResort] = store.generateKyberPreKeys(1, true, now());
  const kyber = oneTime ? store.generateKyberPreKeys(1, false, now())[0] : lastResort;
  const preKey = oneTime ? store.generatePreKeys(1)[0] : undefined;
  return {
    name: store.name,
    deviceId: store.deviceId,
    registrationId: store.registrationId,
    identityKey: store.identityKey,
    signed: { keyId: signed.keyId, publicKey: signed.publicKey, signature: signed.signature },
    kyber: { keyId: kyber.keyId, publicKey: kyber.publicKey, signature: kyber.signature },
    preKey: preKey && { keyId: preKey.keyId, publicKey: preKey.publicKey },
  };
}

function startSession(store, bundle) {
  store.processPreKeyBundle(
    bundle.name,
    bundle.deviceId,
    bundle.registrationId,
    bundle.identityKey,
    bundle.signed.keyId,
    bundle.signed.publicKey,
    bundle.signed.signature,
    bundle.kyber.keyId,
    bundle.kyber.publicKey,
    bundle.kyber.signature,
    bundle.preKey?.keyId,
    bundle.preKey?.publicKey,
    now(),
  );
}

function send(from, to, text) {
  const message = from.encrypt(to.name, to.deviceId, enc.encode(text), now());
  return { type: message.messageType, body: message.body };
}

function receive(to, from, message) {
  return dec.decode(to.decrypt(from.name, from.deviceId, message.type, message.body));
}

function code(fn) {
  try {
    fn();
  } catch (error) {
    return String(error.message).split(":")[0];
  }
  return "no error";
}

test(`the module loads (${pkgDir})`, () => {
  assert.equal(libsignalVersion(), "v0.109.2");
});

test("PQXDH, then 20 messages each way, interleaved", () => {
  const alice = CryptoStore.create("alice", 1);
  const bob = CryptoStore.create("bob", 1);
  assert.equal(alice.identityKey.length, 33);
  assert.notDeepEqual(alice.identityKey, bob.identityKey);

  const bundle = publish(bob);
  assert.equal(bundle.kyber.publicKey.length, 1569, "a Kyber-1024 public key and its type byte");
  assert.equal(bob.preKeyCount(), 1);
  assert.equal(bob.kyberPreKeyCount(), 1);

  assert.equal(alice.hasSession("bob", 1, now()), false);
  startSession(alice, bundle);
  assert.equal(alice.hasSession("bob", 1, now()), true);

  // The first message carries the handshake: a prekey message.
  const first = send(alice, bob, "hello bob");
  assert.equal(first.type, PREKEY);
  assert.equal(receive(bob, alice, first), "hello bob");

  // Decrypting it consumed Bob's one-time EC and Kyber prekeys.
  assert.equal(bob.preKeyCount(), 0);
  assert.equal(bob.kyberPreKeyCount(), 0);

  // Bob's reply acknowledges the session; from here both sides send normal messages.
  const reply = send(bob, alice, "hello alice");
  assert.equal(reply.type, WHISPER);
  assert.equal(receive(alice, bob, reply), "hello alice");

  let sizes = 0;
  for (let i = 0; i < 20; i++) {
    const a = send(alice, bob, `alice → bob #${i}`);
    assert.equal(a.type, WHISPER);
    assert.equal(receive(bob, alice, a), `alice → bob #${i}`);

    const b = send(bob, alice, `bob → alice #${i}`);
    assert.equal(b.type, WHISPER);
    assert.equal(receive(alice, bob, b), `bob → alice #${i}`);
    sizes += a.body.length + b.body.length;
  }
  assert.ok(sizes > 0);
});

test("messages delivered out of order still decrypt, and a replay does not", () => {
  const alice = CryptoStore.create("alice", 1);
  const bob = CryptoStore.create("bob", 1);
  startSession(alice, publish(bob));
  assert.equal(receive(bob, alice, send(alice, bob, "0")), "0");
  assert.equal(receive(alice, bob, send(bob, alice, "ack")), "ack");

  const one = send(alice, bob, "1");
  const two = send(alice, bob, "2");
  const three = send(alice, bob, "3");
  assert.equal(receive(bob, alice, three), "3");
  assert.equal(receive(bob, alice, one), "1");
  assert.equal(receive(bob, alice, two), "2");
  assert.equal(code(() => receive(bob, alice, two)), "duplicate_message");
});

test("a tampered ciphertext is refused", () => {
  const alice = CryptoStore.create("alice", 1);
  const bob = CryptoStore.create("bob", 1);
  startSession(alice, publish(bob));

  // The handshake itself: a prekey message ends with the Kyber ciphertext,
  // so a flipped bit there derives a different secret and the MAC fails.
  const handshake = send(alice, bob, "0");
  assert.equal(handshake.type, PREKEY);
  const forged = { type: PREKEY, body: Uint8Array.from(handshake.body) };
  forged.body[forged.body.length - 12] ^= 0x01;
  assert.equal(code(() => receive(bob, alice, forged)), "invalid_message");
  assert.equal(bob.hasSession("alice", 1, now()), false, "a failed handshake leaves no session");
  assert.equal(receive(bob, alice, handshake), "0");
  assert.equal(receive(alice, bob, send(bob, alice, "ack")), "ack");

  // An established session: a flipped bit in the body fails the MAC.
  const message = send(alice, bob, "untouched");
  assert.equal(message.type, WHISPER);
  const tampered = { type: WHISPER, body: Uint8Array.from(message.body) };
  tampered.body[tampered.body.length - 12] ^= 0x01;
  assert.equal(code(() => receive(bob, alice, tampered)), "invalid_message");
  assert.equal(receive(bob, alice, message), "untouched", "the real message still decrypts");
});

test("export → import → the session continues", () => {
  let alice = CryptoStore.create("alice", 1);
  let bob = CryptoStore.create("bob", 2);
  startSession(alice, publish(bob));
  assert.equal(receive(bob, alice, send(alice, bob, "before")), "before");
  assert.equal(receive(alice, bob, send(bob, alice, "before too")), "before too");

  // A message in flight while both sides are written out and read back.
  const inFlight = send(alice, bob, "in flight");

  const aliceIdentity = alice.identityKey;
  const aliceBytes = alice.exportState();
  const bobBytes = bob.exportState();
  alice.free();
  bob.free();
  alice = CryptoStore.importState(aliceBytes);
  bob = CryptoStore.importState(bobBytes);

  assert.equal(alice.name, "alice");
  assert.equal(bob.deviceId, 2);
  assert.deepEqual(alice.identityKey, aliceIdentity);
  assert.deepEqual(alice.exportState(), aliceBytes, "export is stable");

  assert.equal(receive(bob, alice, inFlight), "in flight");
  for (let i = 0; i < 20; i++) {
    const a = send(alice, bob, `after a${i}`);
    assert.equal(a.type, WHISPER, "no new handshake after import");
    assert.equal(receive(bob, alice, a), `after a${i}`);
    assert.equal(receive(alice, bob, send(bob, alice, `after b${i}`)), `after b${i}`);
  }

  assert.equal(code(() => CryptoStore.importState(new Uint8Array([1, 2, 3]))), "corrupt_state");
});

test("the safety number is the same on both sides", () => {
  const alice = CryptoStore.create("alice", 1);
  const bob = CryptoStore.create("bob", 1);
  const carol = CryptoStore.create("carol", 1);
  startSession(alice, publish(bob));
  assert.equal(receive(bob, alice, send(alice, bob, "hi")), "hi");

  // Each side uses the identity key the session taught it.
  const aliceSees = alice.fingerprint(enc.encode("alice"), enc.encode("bob"), alice.remoteIdentity("bob", 1));
  const bobSees = bob.fingerprint(enc.encode("bob"), enc.encode("alice"), bob.remoteIdentity("alice", 1));

  assert.match(aliceSees.display, /^\d{60}$/);
  assert.equal(aliceSees.display, bobSees.display);
  assert.equal(compareFingerprints(aliceSees.scannable, bobSees.scannable), true);
  assert.equal(compareFingerprints(bobSees.scannable, aliceSees.scannable), true);

  const wrong = carol.fingerprint(enc.encode("carol"), enc.encode("alice"), alice.identityKey);
  assert.notEqual(wrong.display, aliceSees.display);
  assert.equal(compareFingerprints(aliceSees.scannable, wrong.scannable), false);
});

test("with no one-time keys left the last-resort Kyber key is used, and survives", () => {
  const alice = CryptoStore.create("alice", 1);
  const carol = CryptoStore.create("carol", 1);
  const bob = CryptoStore.create("bob", 1);
  const bundle = publish(bob, { oneTime: false });
  assert.equal(bob.preKeyCount(), 0);
  assert.equal(bob.kyberPreKeyCount(), 0);

  // Two different senders may use the same last-resort bundle.
  startSession(alice, bundle);
  startSession(carol, bundle);
  const fromAlice = send(alice, bob, "from alice");
  assert.equal(receive(bob, alice, fromAlice), "from alice");
  assert.equal(receive(bob, carol, send(carol, bob, "from carol")), "from carol");
  assert.equal(receive(alice, bob, send(bob, alice, "to alice")), "to alice");
  assert.equal(receive(carol, bob, send(bob, carol, "to carol")), "to carol");
});

test("a changed identity key is refused until it is trusted", () => {
  const alice = CryptoStore.create("alice", 1);
  const bob = CryptoStore.create("bob", 1);
  startSession(alice, publish(bob));
  assert.equal(receive(bob, alice, send(alice, bob, "hi")), "hi");

  // Bob loses his browser storage and registers again.
  const bobAgain = CryptoStore.create("bob", 1);
  const bundle = publish(bobAgain);
  assert.equal(code(() => startSession(alice, bundle)), "untrusted_identity");
  assert.equal(alice.trustIdentity("bob", 1, bobAgain.identityKey), true);
  startSession(alice, bundle);
  const message = send(alice, bobAgain, "hello again");
  assert.equal(message.type, PREKEY);
  assert.equal(receive(bobAgain, alice, message), "hello again");
});

test("sender keys: one ciphertext, read by every member", () => {
  const group = "5f8d3c1e-3c0b-4c57-9c56-0d1f3f4a9b11";
  const alice = CryptoStore.create("alice", 1);
  let bob = CryptoStore.create("bob", 1);
  const carol = CryptoStore.create("carol", 1);

  // In the product the distribution message travels over each 1:1 session.
  const distribution = alice.createSenderKeyDistributionMessage(group);
  bob.processSenderKeyDistributionMessage("alice", 1, distribution);
  carol.processSenderKeyDistributionMessage("alice", 1, distribution);

  const one = alice.groupEncrypt(group, enc.encode("to the group"));
  assert.equal(dec.decode(bob.groupDecrypt("alice", 1, one)), "to the group");
  assert.equal(dec.decode(carol.groupDecrypt("alice", 1, one)), "to the group");

  // Sender-key state survives export and import as well.
  bob = CryptoStore.importState(bob.exportState());
  const two = alice.groupEncrypt(group, enc.encode("again"));
  assert.equal(dec.decode(bob.groupDecrypt("alice", 1, two)), "again");

  // A member who never got the key cannot read it.
  const dave = CryptoStore.create("dave", 1);
  assert.equal(code(() => dave.groupDecrypt("alice", 1, two)), "no_sender_key");
});

test("what it publishes is what the server accepts", () => {
  // MESSAGING_LIMITS in packages/contracts/src/messaging.ts.
  for (let i = 0; i < 50; i++) {
    const store = CryptoStore.create("alice", 1);
    assert.ok(store.registrationId >= 1 && store.registrationId <= 16380);
    assert.equal(store.identityKey.length, 33);
    assert.equal(store.identityKey[0], 0x05);
    store.free();
  }
  const store = CryptoStore.create("alice", 1);
  const signed = store.generateSignedPreKey(now());
  const [kyber] = store.generateKyberPreKeys(1, false, now());
  const [preKey] = store.generatePreKeys(1);
  assert.deepEqual([signed.publicKey.length, signed.publicKey[0], signed.signature.length], [33, 0x05, 64]);
  assert.deepEqual([kyber.publicKey.length, kyber.publicKey[0], kyber.signature.length], [1569, 0x08, 64]);
  assert.deepEqual([preKey.publicKey.length, preKey.publicKey[0]], [33, 0x05]);
  for (const id of [signed.keyId, kyber.keyId, preKey.keyId]) assert.ok(id >= 1 && id <= 2147483647);
});

test("arguments are checked", () => {
  assert.equal(code(() => CryptoStore.create("", 1)), "invalid_argument");
  assert.equal(code(() => CryptoStore.create("alice", 0)), "invalid_argument");
  assert.equal(code(() => CryptoStore.create("alice", 128)), "invalid_argument");
  const alice = CryptoStore.create("alice", 1);
  assert.equal(code(() => alice.encrypt("nobody", 1, enc.encode("x"), now())), "session_not_found");
  assert.equal(code(() => alice.decrypt("bob", 1, 7, new Uint8Array(4))), "invalid_argument");
});

test("a device takes the number its server assigned, until a session exists", () => {
  // Registration: the store exists before the server has seen it.
  let alice = CryptoStore.create("usr_alice", 1);
  const bob = CryptoStore.create("usr_bob", 1);
  const bundle = publish(alice);
  assert.equal(alice.sessionCount(), 0);

  alice.setLocalDeviceId(7);
  assert.equal(alice.deviceId, 7);
  assert.equal(code(() => alice.setLocalDeviceId(0)), "invalid_argument");
  assert.equal(code(() => alice.setLocalDeviceId(128)), "invalid_argument");

  // The number survives export and import, and the keys published before it
  // changed still start a session at the new address.
  const identity = alice.identityKey;
  alice = CryptoStore.importState(alice.exportState());
  assert.equal(alice.deviceId, 7);
  assert.deepEqual(alice.identityKey, identity);
  startSession(bob, { ...bundle, deviceId: 7 });
  assert.equal(receive(alice, bob, send(bob, alice, "to device 7")), "to device 7");
  assert.equal(receive(bob, alice, send(alice, bob, "from device 7")), "from device 7");

  // Sessions are bound to the address: it cannot move under them.
  assert.equal(alice.sessionCount(), 1);
  assert.equal(code(() => alice.setLocalDeviceId(8)), "invalid_argument");
  assert.equal(alice.deviceId, 7);
  alice.setLocalDeviceId(7); // the number it already has is always fine
});

test("a sender key also pins the device number", () => {
  const alice = CryptoStore.create("usr_alice", 1);
  alice.createSenderKeyDistributionMessage("01234567-89ab-4def-8123-456789abcdef");
  assert.equal(code(() => alice.setLocalDeviceId(2)), "invalid_argument");
});

test("the application's record travels with the keys", () => {
  let store = CryptoStore.create("usr_alice", 1);
  assert.equal(store.appData, "");
  const record = JSON.stringify({ deviceId: "dev_0123456789abcdef0123456789abcdef" });
  store.setAppData(record);
  store = CryptoStore.importState(store.exportState());
  assert.equal(store.appData, record);
  store.setAppData("");
  assert.equal(CryptoStore.importState(store.exportState()).appData, "");
  assert.equal(code(() => store.setAppData("x".repeat(4097))), "invalid_argument");
});

test("a linked device shares the identity key pair and safety number", () => {
  const primary = CryptoStore.create("alice", 1);
  const exported = primary.exportIdentityKeyPair();
  const linked = CryptoStore.createWithIdentity("alice", 2, exported);
  const bob = CryptoStore.create("bob", 1);

  assert.deepEqual(linked.identityKey, primary.identityKey);
  assert.equal(linked.deviceId, 2);

  // Bob establishes a session with both devices; safety numbers match.
  startSession(bob, publish(primary));
  startSession(bob, publish(linked));
  assert.equal(receive(primary, bob, send(bob, primary, "to primary")), "to primary");
  assert.equal(receive(linked, bob, send(bob, linked, "to linked")), "to linked");

  const fpPrimary = primary.fingerprint(enc.encode("alice"), enc.encode("bob"), bob.identityKey);
  const fpLinked = linked.fingerprint(enc.encode("alice"), enc.encode("bob"), bob.identityKey);
  assert.equal(fpPrimary.display, fpLinked.display);

  assert.equal(code(() => CryptoStore.createWithIdentity("alice", 2, new Uint8Array([1, 2, 3]))), "invalid_argument");
});

// up-mesh MS-5: the mesh link's Noise XX handshake and the Ed25519 check of
// mesh credentials, in the same module.
test("Noise XX: both sides prove their static keys and then share an encrypted channel", () => {
  assert.equal(noisePattern(), "Noise_XX_25519_ChaChaPoly_SHA256");
  const a = noiseGenerateKeyPair();
  const b = noiseGenerateKeyPair();
  assert.equal(a.length, 64);
  const prologue = new TextEncoder().encode("up-mesh/1\u0000org_test");
  const i = new NoiseHandshake(true, a.slice(0, 32), prologue);
  const r = new NoiseHandshake(false, b.slice(0, 32), prologue);
  r.readMessage(i.writeMessage(new Uint8Array()));
  assert.deepEqual([...i.readMessage(r.writeMessage(Uint8Array.of(2)))], [2]);
  assert.deepEqual([...r.readMessage(i.writeMessage(Uint8Array.of(3)))], [3]);
  assert.deepEqual([...i.remoteStatic()], [...b.slice(32)]);
  assert.deepEqual([...r.remoteStatic()], [...a.slice(32)]);
  assert.deepEqual([...i.handshakeHash()], [...r.handshakeHash()]);
  const ti = i.intoTransport();
  const tr = r.intoTransport();
  const sealed = ti.encrypt(new TextEncoder().encode("over the air"));
  assert.equal(new TextDecoder().decode(tr.decrypt(sealed)), "over the air");
  sealed[0] ^= 1;
  assert.throws(() => tr.decrypt(sealed));
  assert.throws(() => new NoiseHandshake(true, new Uint8Array(31), prologue));
});

test("Ed25519: a mesh credential's signature verifies, and nothing else does", () => {
  const pair = generateKeyPairSync("ed25519");
  const key = Buffer.from(pair.publicKey.export({ format: "jwk" }).x, "base64url");
  const message = Buffer.from("eyJ2IjoxfQ", "ascii");
  const signature = sign(null, message, pair.privateKey);
  assert.equal(ed25519Verify(key, message, signature), true);
  assert.equal(ed25519Verify(key, Buffer.from("eyJ2IjoyfQ", "ascii"), signature), false);
  assert.equal(ed25519Verify(key.subarray(0, 31), message, signature), false);
  assert.equal(ed25519Verify(key, message, new Uint8Array(64)), false);
});

test("Ed25519 signing (MS-10): what a phone signs, the server's WebCrypto verifies", async () => {
  const pair = ed25519GenerateKeyPair();
  assert.equal(pair.length, 64);
  const message = new TextEncoder().encode("up-mesh-envelope/v1\norg_x");
  const signature = ed25519Sign(pair.slice(0, 32), message);
  assert.equal(signature.length, 64);
  assert.equal(ed25519Verify(pair.slice(32), message, signature), true);
  const key = await crypto.subtle.importKey("raw", pair.slice(32), { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message), true);
  assert.throws(() => ed25519Sign(new Uint8Array(31), message));
});
