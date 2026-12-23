import { createHash } from "node:crypto";
import { MESH_BRIDGE_LIMITS, meshEnvelopeSigningText, type MeshBridgePacket, type MeshBridgeResponse } from "@saas/contracts/messaging";
import { ALICE, BOB, CAROL, ORG_A, ORG_A_PUBLIC, createHarness, json, registerDevice, type Harness, type RegisteredDevice } from "./helpers";

// up-mesh MS-10: the bridge. A phone with signal hands the server envelopes
// the offline mesh carried for others, on their senders' behalf.

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const bridgePath = `/v1/organizations/${ORG_A_PUBLIC}/mesh/bridge`;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const sha256hex = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function hint(device: string, day: number): string {
  return sha256hex(`up-mesh/hint\u0000${ORG_A_PUBLIC}\u0000${device}\u0000${day}`).slice(0, 32);
}

interface Sender {
  device: RegisteredDevice;
  keys: CryptoKeyPair;
}

async function meshSigningSecret(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return Buffer.from(new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer)).toString("base64");
}

/** A device that joined the mesh with a sign key, as the app does. */
async function sender(h: Harness, user: string, withSignKey = true): Promise<Sender> {
  const device = await registerDevice(h, user, ORG_A_PUBLIC);
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const signKey = b64(new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer));
  const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/mesh-credential`, user, {
    linkKey: b64(new Uint8Array(32).fill(3)),
    ...(withSignKey ? { signKey } : {}),
  });
  expect(res.status).toBe(200);
  return { device, keys };
}

async function packet(
  s: Sender,
  user: string,
  conversationId: string,
  to: RegisteredDevice,
  overrides: Partial<MeshBridgePacket> & { signWith?: CryptoKey; created?: number } = {},
): Promise<MeshBridgePacket> {
  const created = overrides.created ?? Math.floor(Date.now() / 1000);
  const ciphertext = new Uint8Array([3, 1, 4, 1, 5, 9, 2, 6]);
  const base: MeshBridgePacket = {
    hint: Buffer.from(hint(to.id, Math.floor((created * 1000) / 86_400_000)), "hex").toString("base64"),
    created,
    conversationId,
    senderUserId: user,
    senderDeviceId: s.device.id,
    senderDeviceNumber: 1,
    type: 3,
    ciphertext: b64(ciphertext),
    sentAt: new Date(created * 1000).toISOString(),
    signature: "",
  };
  const p = { ...base, ...overrides };
  const text = meshEnvelopeSigningText({
    org: ORG_A_PUBLIC,
    conversationId: p.conversationId,
    senderDeviceId: p.senderDeviceId,
    hintHex: Buffer.from(p.hint, "base64").toString("hex"),
    type: p.type,
    sentAt: p.sentAt,
    ciphertextSha256Hex: sha256hex(Buffer.from(base.ciphertext, "base64")),
  });
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, overrides.signWith ?? s.keys.privateKey, new TextEncoder().encode(text)));
  const out = { ...p, signature: overrides.signature ?? Buffer.from(sig).toString("base64url") } as MeshBridgePacket & { signWith?: CryptoKey };
  delete out.signWith;
  return out;
}

describe("MS-10: POST /mesh/bridge", () => {
  let h: Harness;
  let alice: Sender;
  let bob: RegisteredDevice;
  let conversationId: string;

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, DAVE, "builder");
    h.env.MESH_SIGNING_KEY = await meshSigningSecret();
    alice = await sender(h, ALICE);
    bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await registerDevice(h, DAVE, ORG_A_PUBLIC);
    const opened = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations`, ALICE, { kind: "direct", userId: BOB });
    expect(opened.status).toBeLessThan(300);
    conversationId = (await json<{ data: { conversation: { id: string } } }>(opened)).data.conversation.id;
  });
  afterEach(() => h.close());

  const bridge = async (by: string, packets: unknown[]) => {
    const res = await h.call("POST", bridgePath, by, { packets });
    return { status: res.status, body: res.status === 200 ? (await json<{ data: MeshBridgeResponse }>(res)).data : null };
  };

  it("delivers a signed envelope to the device its hint names, carried by a member who is not in the conversation", async () => {
    const p = await packet(alice, ALICE, conversationId, bob);
    const res = await bridge(DAVE, [p]);
    expect(res).toEqual({ status: 200, body: { results: ["delivered"] } });
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("SF-1: a packet for someone who blocked its sender is taken and goes nowhere; unblocked, the next one arrives", async () => {
    const blockPath = `/v1/organizations/${ORG_A_PUBLIC}/blocks/${ALICE}`;
    expect((await h.call("PUT", blockPath, BOB)).status).toBe(200);
    // The carrier is told "delivered", so the packet is not carried on and nothing says a block exists.
    expect(await bridge(DAVE, [await packet(alice, ALICE, conversationId, bob)])).toEqual({ status: 200, body: { results: ["delivered"] } });
    expect(h.mailbox(bob).count("envelopes")).toBe(0);

    expect((await h.call("DELETE", blockPath, BOB)).status).toBe(200);
    const later = await packet(alice, ALICE, conversationId, bob);
    expect((await bridge(DAVE, [later])).body?.results).toEqual(["delivered"]);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("opens a direct chat its sender started offline (the id the server would derive), then delivers", async () => {
    const dave = await registerDevice(h, DAVE, ORG_A_PUBLIC);
    // Alice and Dave have never talked: no conversation exists. Alice's phone derived its id offline.
    const uuid = await (await import("../../../apps/messaging-worker/src/ids")).directConversationId(ORG_A, ALICE, DAVE);
    const offlineId = `cnv_${uuid.replace(/-/g, "")}`;
    const p = await packet(alice, ALICE, offlineId, dave);
    expect((await bridge(BOB, [p])).body?.results).toEqual(["delivered"]);
    expect(h.mailbox(dave).count("envelopes")).toBe(1);
    const seen = await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${offlineId}`, DAVE);
    expect(seen.status).toBe(200);
    // An id that is no pair's direct chat stays refused.
    const bogus = await packet(alice, ALICE, `cnv_${"0".repeat(32)}`, dave);
    expect((await bridge(BOB, [bogus])).body?.results).toEqual(["refused"]);
  });

  it("stores it once, however many bridges hand it over", async () => {
    const p = await packet(alice, ALICE, conversationId, bob);
    await bridge(DAVE, [p]);
    await bridge(BOB, [p]);
    await bridge(DAVE, [p, p]);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("refuses anything the sender did not sign, or signed differently", async () => {
    const forger = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const good = await packet(alice, ALICE, conversationId, bob);
    const cases = [
      await packet(alice, ALICE, conversationId, bob, { signWith: forger.privateKey }),
      { ...good, ciphertext: b64(new Uint8Array([9, 9, 9])) },
      { ...good, type: 2 },
      { ...good, sentAt: new Date(Date.now() - 1000).toISOString() },
      { ...good, signature: Buffer.alloc(64).toString("base64url") },
    ];
    const res = await bridge(DAVE, cases);
    expect(res.body?.results).toEqual(["refused", "refused", "refused", "refused", "refused"]);
    expect(h.mailbox(bob).count("envelopes")).toBe(0);
  });

  it("refuses a sender with no sign key on record, or claiming another member's device", async () => {
    const noKey = await sender(h, BOB, false);
    const p1 = await packet(noKey, BOB, conversationId, (await registerDevice(h, ALICE, ORG_A_PUBLIC)));
    const p2 = await packet(alice, BOB, conversationId, bob); // Alice's device, claimed by Bob
    expect((await bridge(DAVE, [p1, p2])).body?.results).toEqual(["refused", "refused"]);
  });

  it("refuses a hint that names no device in the conversation, a conversation the sender is not in, and stale packets", async () => {
    const dave = await registerDevice(h, DAVE, ORG_A_PUBLIC);
    const notInIt = await packet(alice, ALICE, conversationId, dave);
    const other = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations`, BOB, { kind: "direct", userId: DAVE });
    const bobDave = (await json<{ data: { conversation: { id: string } } }>(other)).data.conversation.id;
    const wrongConversation = await packet(alice, ALICE, bobDave, dave);
    const stale = await packet(alice, ALICE, conversationId, bob, { created: Math.floor(Date.now() / 1000) - 14 * 3600 });
    expect((await bridge(DAVE, [notInIt, wrongConversation, stale])).body?.results).toEqual(["refused", "refused", "refused"]);
  });

  it("HD-9: a packet's age is the time its sender signed, whatever the carrier writes as `created`", async () => {
    const old = Math.floor(Date.now() / 1000) - 14 * 3600;
    // Signed fourteen hours ago. The carrier rewrites the unsigned `created` to now.
    const signedOld = await packet(alice, ALICE, conversationId, bob, { created: old });
    const madeYoung = { ...signedOld, created: Math.floor(Date.now() / 1000) };
    expect((await bridge(DAVE, [madeYoung])).body?.results).toEqual(["refused"]);
    expect(h.mailbox(bob).count("envelopes")).toBe(0);

    // And a fresh packet is not made stale by a wrong `created`.
    const fresh = await packet(alice, ALICE, conversationId, bob);
    expect((await bridge(DAVE, [{ ...fresh, created: old }])).body?.results).toEqual(["delivered"]);

    // A signed time that is not a time is refused.
    const garbled = await packet(alice, ALICE, conversationId, bob, { sentAt: "yesterday-ish" });
    expect((await bridge(DAVE, [garbled])).body?.results).toEqual(["refused"]);
  });

  it("HD-9: counts bridged packets against the budget of the member who signed them, whoever carries them", async () => {
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      const limit = MESH_BRIDGE_LIMITS.perSenderPerMinute;
      const made: MeshBridgePacket[] = [];
      for (let i = 0; i < limit + 3; i++) {
        made.push(await packet(alice, ALICE, conversationId, bob, { created: Math.floor(frozen / 1000) - i }));
      }
      const results: string[] = [];
      // Two carriers, turn about: the budget is the sender's, not the carrier's.
      for (let i = 0; i < made.length; i += MESH_BRIDGE_LIMITS.maxPackets) {
        const res = await bridge((i / MESH_BRIDGE_LIMITS.maxPackets) % 2 === 0 ? DAVE : BOB, made.slice(i, i + MESH_BRIDGE_LIMITS.maxPackets));
        expect(res.status).toBe(200);
        results.push(...res.body!.results);
      }
      expect(results.filter((r) => r === "delivered")).toHaveLength(limit);
      expect(results.slice(limit)).toEqual(["retry", "retry", "retry"]);
      expect(h.mailbox(bob).count("envelopes")).toBe(limit);

      // Packets the sender did not sign spend nothing of it…
      const forger = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
      const forged = await packet(alice, ALICE, conversationId, bob, { signWith: forger.privateKey });
      expect((await bridge(DAVE, [forged])).body?.results).toEqual(["refused"]);

      // …and it refills with time: a minute on, the ones told to retry go through.
      Date.now = () => frozen + 60_000;
      const again = await bridge(DAVE, made.slice(limit));
      expect(again.body?.results).toEqual(["delivered", "delivered", "delivered"]);
    } finally {
      Date.now = realNow;
    }
  }, 60_000);

  it("HD-8: hands nothing to the device of someone who is no longer a member of the workspace", async () => {
    // Bob has been removed; messaging has not been told yet, so his device
    // and his place in the conversation are still on record.
    h.directory.remove(ORG_A, BOB);
    const res = await bridge(DAVE, [await packet(alice, ALICE, conversationId, bob)]);
    expect(res).toEqual({ status: 200, body: { results: ["refused"] } });
    expect(h.mailbox(bob).count("envelopes")).toBe(0);

    // Back in the workspace, the same packet is delivered.
    h.directory.add(ORG_A, BOB, "builder");
    const again = await bridge(DAVE, [await packet(alice, ALICE, conversationId, bob)]);
    expect(again.body).toEqual({ results: ["delivered"] });
  });

  it("HD-8: refuses what a removed member's phone signed, once their messaging has ended", async () => {
    const before = await packet(alice, ALICE, conversationId, bob);
    h.directory.remove(ORG_A, ALICE);
    const ended = await h.call("POST", `/v1/internal/organizations/${ORG_A_PUBLIC}/members/${ALICE}/removed`, null, undefined, "user", {
      "x-internal-caller": "membership-worker",
    });
    expect(ended.status).toBe(200);
    // Signed while still a member, carried in afterwards: the credential is gone.
    const res = await bridge(DAVE, [before, await packet(alice, ALICE, conversationId, bob)]);
    expect(res.body).toEqual({ results: ["refused", "refused"] });
    expect(h.mailbox(bob).count("envelopes")).toBe(0);
  });

  it("is for members of the workspace only, and validates its body", async () => {
    const p = await packet(alice, ALICE, conversationId, bob);
    const outsider = await h.call("POST", bridgePath, CAROL, { packets: [p] });
    expect(outsider.status).toBeGreaterThanOrEqual(403);
    expect((await h.call("POST", bridgePath, DAVE, { packets: [] })).status).toBe(422);
    expect((await h.call("POST", bridgePath, DAVE, { packets: new Array(51).fill(p) })).status).toBe(422);
    expect((await bridge(DAVE, [{ hint: "x" }])).body?.results).toEqual(["refused"]);
  });

  it("the credential route refuses a sign key that is not an Ed25519 public key", async () => {
    for (const bad of ["", "not base64!", Buffer.alloc(31).toString("base64")]) {
      const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${alice.device.id}/mesh-credential`, ALICE, {
        linkKey: b64(new Uint8Array(32).fill(3)),
        signKey: bad,
      });
      expect(res.status).toBe(422);
    }
  });
});
