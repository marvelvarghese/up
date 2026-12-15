/**
 * up-mesh MS-6: two members with no internet at all chat over the mesh.
 *
 * The real Messenger, MessageStore, mesh-aware API and MeshRuntime, the real
 * packages/mesh with Noise XX and Ed25519 from packages/crypto's WebAssembly,
 * credentials signed as messaging-worker signs them, and an offline pack.
 * Between the two phones: a fake radio (what the native plugin does: peers
 * and chunks). Every server call fails as it does with no network.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OfflinePackResponse } from "@saas/contracts/messaging";
import { meshCrypto, type CryptoModule } from "@saas/mesh";
import { directConversationId as serverDirectId } from "../../../../apps/messaging-worker/src/ids";
import { toBase64 } from "@web-console-next/lib/up/base64";
import { meshAwareApi } from "@web-console-next/lib/up/mesh/mesh-api";
import { MeshRuntime } from "@web-console-next/lib/up/mesh/mesh-runtime";
import { directConversationId } from "@web-console-next/lib/up/mesh/offline-pack";
import type { PeerUpEvent, UpMeshPlugin } from "@web-console-next/lib/up/mesh/plugin";
import { decodeEnvelopeBody, encodeEnvelopeBody } from "@web-console-next/lib/up/mesh/envelope-body";
import { Messenger } from "@web-console-next/lib/up/messenger";
import { FAKE_ORG_UUID, FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, connect, settle, stopAll, thread, type TestDevice } from "./chat-harness";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "../../../../packages/crypto/pkg");
const glue = (await import(path.join(pkg, "up_crypto.js"))) as CryptoModule & { initSync(o: { module: Buffer }): void };
glue.initSync({ module: readFileSync(path.join(pkg, "up_crypto_bg.wasm")) });
const mc = meshCrypto(glue);

const ORG_UUID = FAKE_ORG_UUID;
const ORG = `org_${ORG_UUID.replace(/-/g, "")}`;

/** Two native plugins on one radio: what apps/mobile's UpMesh does, in memory. */
class FakeRadio {
  private readonly plugins = new Map<string, FakePlugin>();
  readonly carried: Uint8Array[] = [];
  plugin(name: string): FakePlugin {
    const p = new FakePlugin(name, this);
    this.plugins.set(name, p);
    return p;
  }
  private readonly linked = new Set<string>();
  /** Every phone that has started is in range of every other. */
  started(): void {
    const up = [...this.plugins.values()].filter((p) => p.on);
    for (const a of up) {
      for (const b of up) {
        const pair = [a.name, b.name].sort().join("|");
        if (a === b || this.linked.has(pair)) continue;
        this.linked.add(pair);
        setTimeout(() => {
          b.emit("peerUp", { peer: a.name, initiator: false, mtu: 185, transport: "lan" });
          a.emit("peerUp", { peer: b.name, initiator: true, mtu: 185, transport: "lan" });
        }, 0);
      }
    }
  }
  deliver(from: string, to: string, data: string): void {
    this.carried.push(Buffer.from(data, "base64"));
    setTimeout(() => this.plugins.get(to)?.emit("frame", { peer: from, data }), 0);
  }
}

class FakePlugin implements UpMeshPlugin {
  on = false;
  private readonly handlers = new Map<string, Array<(e: never) => void>>();
  constructor(
    readonly name: string,
    private readonly radio: FakeRadio,
  ) {}
  async start() {
    this.on = true;
    this.radio.started();
    return { transports: ["lan"] };
  }
  async stop() {
    this.on = false;
  }
  async send(o: { peer: string; data: string }) {
    this.radio.deliver(this.name, o.peer, o.data);
  }
  async disconnect() {}
  async addListener(event: string, listener: (e: never) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
    return { remove: async () => void list.splice(list.indexOf(listener), 1) };
  }
  emit(event: "peerUp", e: PeerUpEvent): void;
  emit(event: "frame", e: { peer: string; data: string }): void;
  emit(event: string, e: unknown): void {
    for (const h of this.handlers.get(event) ?? []) h(e as never);
  }
}

const signer = generateKeyPairSync("ed25519");
const signerKey = {
  keyId: "msk_test",
  publicKey: Buffer.from(signer.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
};
function signed(claims: object) {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { payload, signature: sign(null, Buffer.from(payload, "ascii"), signer.privateKey).toString("base64url") };
}

function packFor(devices: TestDevice[]): OfflinePackResponse {
  return {
    org: ORG,
    generatedAt: new Date().toISOString(),
    signingKeys: [signerKey],
    devices: devices.map((d, i) => ({
      userId: d.userId,
      deviceId: d.deviceId,
      deviceNumber: d.deviceNumber,
      registrationId: 1000 + i,
      identityKey: toBase64(d.crypto.info.identityKey),
      signedPreKey: { keyId: 1, publicKey: "AA==", signature: "AA==" },
      kyberLastResortPreKey: { keyId: 2, publicKey: "AA==", signature: "AA==" },
    })),
    revocations: { ...signed({ v: 1, org: ORG, kid: signerKey.keyId, iat: 1, devices: [] }), claims: { v: 1, org: ORG, kid: signerKey.keyId, iat: 1, devices: [] } },
  };
}

/** A phone with no internet: every server call fails like fetch does; the mesh answers instead. */
async function offlinePhone(
  device: TestDevice,
  radio: FakeRadio,
  pack: () => OfflinePackResponse,
  online: { value: boolean },
  options: { server?: FakeUpServer; now?: () => number } = {},
) {
  const offline = new TypeError("Failed to fetch");
  const base = device.api;
  const gate = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    if (!online.value) throw offline;
    return fn(...a);
  };
  let runtime: MeshRuntime | null = null;
  const api = meshAwareApi(
    {
      createConversation: gate(base.createConversation),
      getConversation: gate(base.getConversation),
      listConversations: gate(base.listConversations),
      fetchPreKeyBundles: gate(base.fetchPreKeyBundles),
      sendMessage: gate(base.sendMessage),
    },
    { mesh: () => runtime, store: () => device.store, userId: device.userId, deviceId: device.deviceId },
  );
  const messenger = new Messenger({
    userId: device.userId,
    deviceId: device.deviceId,
    deviceNumber: device.deviceNumber,
    crypto: device.crypto,
    api,
    store: device.store,
    now: () => Date.now(),
    retryDelayMs: () => 5,
  });
  device.messenger.stop();
  device.messenger = messenger;
  runtime = new MeshRuntime({
    userId: device.userId,
    deviceId: device.deviceId,
    deviceNumber: device.deviceNumber,
    store: device.store,
    plugin: radio.plugin(device.deviceId),
    crypto: mc,
    ...(options.now ? { now: options.now } : {}),
    api: {
      bridge: async (body) => {
        if (!online.value) throw new TypeError("Failed to fetch");
        const result = options.server!.route(device.userId, "POST", "/mesh/bridge", new URLSearchParams(), body, null);
        if (!result || result === "network" || "error" in result) throw new Error("bridge refused");
        return (result as { data: unknown }).data as never;
      },
      // Fetched while online, before the internet went.
      issueMeshCredential: async (deviceId, body) => {
        if (body.signKey) options.server?.meshSignKeys.set(deviceId, body.signKey);
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          v: 1 as const,
          org: ORG,
          user: device.userId,
          device: deviceId,
          identityKey: toBase64(device.crypto.info.identityKey),
          linkKey: body.linkKey,
          kid: signerKey.keyId,
          iat: now,
          exp: now + 14 * 86_400,
        };
        return { ...signed(claims), claims };
      },
      getOfflinePack: async () => pack(),
    },
    onEnvelope: (envelope) => messenger.receive(envelope, { road: "mesh" }),
    // The stand-in crypto's first messages are JSON, not libsignal's protobuf.
    preKeyIdentity: fakePreKeyIdentity,
  });
  await runtime.refresh();
  return runtime;
}

function fakePreKeyIdentity(body: Uint8Array): Uint8Array | null {
  try {
    return Buffer.from((JSON.parse(Buffer.from(body).toString()) as { identity: string }).identity, "base64");
  } catch {
    return null;
  }
}

/** The workspace's members, as the fake server knows them. */
const people = () => [
  { userId: ASHA, displayName: "Asha", email: "asha@example.com", role: "owner" },
  { userId: BEN, displayName: "Ben", email: "ben@example.com", role: "viewer" },
  { userId: CHIARA, displayName: "Chiara", email: "chiara@example.com", role: "viewer" },
];

afterEach(() => stopAll());

describe("up-mesh MS-9: one outbox, two roads", () => {
  it("a message sent offline over the mesh reaches every recipient device exactly once when the server is back", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const ben = await addDevice(server, BEN, { connect: false });
    const benLaptop = await addDevice(server, BEN, { connect: false, sameIdentityAs: ben }); // Ben's linked laptop: not in the mesh
    const radio = new FakeRadio();
    const pack = () => packFor([asha, ben, benLaptop]);
    const online = { value: true };
    const ashaMesh = await offlinePhone(asha, radio, pack, online);
    const benMesh = await offlinePhone(ben, radio, pack, online);
    online.value = false;
    await ashaMesh.start();
    await benMesh.start();
    await settle([asha, ben], 10);

    const conversation = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conversation.id, "From the valley, no signal");
    await settle([asha, ben]);
    expect((await thread(ben, conversation.id)).filter((m) => m.id === sent!.id)).toHaveLength(1);
    expect(await thread(benLaptop, conversation.id)).toEqual([]);
    expect(asha.store.outbox().some((e) => e.id === sent!.id && e.meshCarried)).toBe(true); // still owed to the server

    // The internet comes back: the same ciphertexts go to the server, which delivers to every device.
    online.value = true;
    connect(server, ben);
    connect(server, benLaptop);
    connect(server, asha);
    asha.messenger.pump();
    await settle([asha, ben, benLaptop], 80);

    expect(asha.store.outbox().filter((e) => e.id === sent!.id)).toEqual([]);
    expect((await thread(ben, conversation.id)).filter((m) => m.id === sent!.id)).toHaveLength(1); // the repeat was dropped
    const onLaptop = (await thread(benLaptop, conversation.id)).filter((m) => m.id === sent!.id);
    expect(onLaptop.map((m) => [m.body, m.road])).toEqual([["From the valley, no signal", undefined]]);
    const mine = (await thread(asha, conversation.id)).find((m) => m.id === sent!.id);
    expect(mine?.status === "delivered" || mine?.status === "read").toBe(true); // ticks from both roads merged, never lower
    expect(mine?.road).toBe("mesh");
    await ashaMesh.stop();
    await benMesh.stop();
  }, 30_000);
});

describe("up-mesh MS-10: the bridge", () => {
  it("A offline, B bridging, D online elsewhere: A's message reaches D, and D's reply reaches A when A is next online", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const ben = await addDevice(server, BEN, { connect: false });
    const chiara = await addDevice(server, CHIARA); // online, far away, not in the mesh
    const radio = new FakeRadio();
    const pack = () => packFor([asha, ben, chiara]);
    const clock = { value: Date.now() };
    const now = () => clock.value;
    const ashaOnline = { value: true };
    const benOnline = { value: true };
    const ashaMesh = await offlinePhone(asha, radio, pack, ashaOnline, { server, now });
    const benMesh = await offlinePhone(ben, radio, pack, benOnline, { server, now });
    ashaOnline.value = false; // Asha is in the valley; Ben, beside her, has one bar
    await ashaMesh.start();
    await benMesh.start();
    await settle([asha, ben, chiara], 10);

    // Asha writes to Chiara, whom she has never messaged, with no internet.
    const conversation = await asha.messenger.openDirect(CHIARA);
    const sent = await asha.messenger.sendText(conversation.id, "Stuck at the pass, all fine");
    await settle([asha, ben, chiara]);
    expect((await thread(asha, conversation.id)).find((m) => m.id === sent!.id)?.road).toBe("mesh");
    expect(await thread(chiara, conversation.id)).toEqual([]);

    // Ben's phone has held it for half a minute: it hands it to the server.
    clock.value += 31_000;
    expect(await benMesh.bridge()).toBe(1);
    await settle([asha, ben, chiara], 40);
    const atChiara = (await thread(chiara, conversation.id)).filter((m) => m.kind === "text");
    expect(atChiara.map((m) => m.body)).toEqual(["Stuck at the pass, all fine"]);
    expect(await thread(ben, conversation.id)).toEqual([]); // Ben carried it and read nothing
    expect(await benMesh.bridge()).toBe(0); // and holds it no longer

    // Chiara answers; Asha gets it when she is next online.
    await chiara.messenger.sendText(conversation.id, "Glad to hear. Stay put.");
    await settle([asha, ben, chiara], 40);
    ashaOnline.value = true;
    connect(server, asha);
    await settle([asha, ben, chiara], 60);
    const atAsha = (await thread(asha, conversation.id)).filter((m) => m.kind === "text").map((m) => m.body);
    expect(atAsha).toEqual(expect.arrayContaining(["Stuck at the pass, all fine", "Glad to hear. Stay put."]));
    await ashaMesh.stop();
    await benMesh.stop();
  }, 30_000);

  it("a bridge cannot hand over an envelope its sender did not sign", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const chiara = await addDevice(server, CHIARA, { connect: false });
    const body = { packets: [{ hint: Buffer.alloc(16).toString("base64"), created: Math.floor(Date.now() / 1000), conversationId: `cnv_${"1".repeat(32)}`, senderUserId: ASHA, senderDeviceId: asha.deviceId, senderDeviceNumber: asha.deviceNumber, type: 3, ciphertext: "AAEC", sentAt: new Date().toISOString(), signature: Buffer.alloc(64).toString("base64url") }] };
    server.meshSignKeys.set(asha.deviceId, Buffer.alloc(32, 7).toString("base64"));
    const result = server.route(chiara.userId, "POST", "/mesh/bridge", new URLSearchParams(), body, null) as { data: { results: string[] } };
    expect(result.data.results).toEqual(["refused"]);
  });
});

describe("up-mesh MS-9: a group over the mesh", () => {
  it("a group of three, made online, chats with no internet: sender keys and all", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    const radio = new FakeRadio();
    const pack = () => packFor([asha, ben, chiara]);
    const online = { value: true };
    const meshes = [await offlinePhone(asha, radio, pack, online), await offlinePhone(ben, radio, pack, online), await offlinePhone(chiara, radio, pack, online)];
    // The phones were online when the group was made.
    for (const d of [asha, ben, chiara]) connect(server, d);
    const group = await asha.messenger.createGroup({ name: "Trek", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara], 60);
    expect(ben.store.conversation(group.id)?.kind).toBe("group");
    expect(chiara.store.conversation(group.id)?.kind).toBe("group");

    // Then the signal went.
    online.value = false;
    for (const d of [asha, ben, chiara]) d.socket?.stop();
    for (const m of meshes) await m.start();
    await settle([asha, ben, chiara], 10);
    expect(meshes.map((m) => m.status.nearby)).toEqual([2, 2, 2]);

    const a = await asha.messenger.sendText(group.id, "Camp at the lake?");
    await settle([asha, ben, chiara], 60);
    const b = await ben.messenger.sendText(group.id, "Yes, by six");
    await settle([asha, ben, chiara], 60);
    const c = await chiara.messenger.sendText(group.id, "Bringing the stove");
    await settle([asha, ben, chiara], 60);

    for (const d of [asha, ben, chiara]) {
      const bodies = (await thread(d, group.id)).filter((m) => m.kind === "text").map((m) => m.body).sort();
      expect(bodies).toEqual(["Bringing the stove", "Camp at the lake?", "Yes, by six"]);
    }
    for (const [d, sent] of [[asha, a], [ben, b], [chiara, c]] as const) {
      const mine = (await thread(d, group.id)).find((m) => m.id === sent!.id);
      expect(mine?.road).toBe("mesh");
      expect(mine?.status === "delivered" || mine?.status === "read").toBe(true);
    }
    for (const m of meshes) await m.stop();
  }, 30_000);
});

describe("up-mesh MS-6: a chat with no internet", () => {
  it("computes a direct conversation's id exactly as the server does", async () => {
    expect(await directConversationId(ORG, ASHA, BEN)).toBe(`cnv_${(await serverDirectId(ORG_UUID, ASHA, BEN)).replace(/-/g, "")}`);
    expect(await directConversationId(ORG, BEN, ASHA)).toBe(await directConversationId(ORG, ASHA, BEN));
  });

  it("round-trips an envelope body and refuses a malformed one", () => {
    const e = {
      conversationId: "cnv_" + "1".repeat(32),
      senderUserId: ASHA,
      senderDeviceId: "dev_" + "2".repeat(32),
      senderDeviceNumber: 1,
      type: 3,
      ciphertext: Uint8Array.of(1, 2, 3),
      sentAt: "2026-12-15T10:00:00.000Z",
    };
    expect(decodeEnvelopeBody(encodeEnvelopeBody(e))).toEqual(e);
    expect(decodeEnvelopeBody(Uint8Array.of(0, 2, 123, 125))).toBeNull();
    expect(decodeEnvelopeBody(encodeEnvelopeBody({ ...e, conversationId: "nope" }))).toBeNull();
  });

  it("starts a conversation offline from the pack, and both sides see two ticks", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const ben = await addDevice(server, BEN, { connect: false });
    const radio = new FakeRadio();
    const pack = () => packFor([asha, ben]);
    const online = { value: true };
    const ashaMesh = await offlinePhone(asha, radio, pack, online);
    const benMesh = await offlinePhone(ben, radio, pack, online);
    online.value = false; // the internet goes; the phones have their packs and credentials

    await ashaMesh.start();
    await benMesh.start();
    await settle([asha, ben], 10);
    expect(ashaMesh.status).toEqual({ state: "on", nearby: 1 });
    expect(benMesh.status).toEqual({ state: "on", nearby: 1 });

    // Asha has never talked to Ben, has no session with him, and the server is unreachable.
    expect(asha.crypto.sessions.size).toBe(0);
    const conversation = await asha.messenger.openDirect(BEN);
    expect(conversation.id).toBe(await directConversationId(ORG, ASHA, BEN));
    const sent = await asha.messenger.sendText(conversation.id, "Anyone there? No signal here.");
    await settle([asha, ben]);

    const atBen = await thread(ben, conversation.id);
    expect(atBen.map((m) => m.body)).toContain("Anyone there? No signal here.");
    const mine = (await thread(asha, conversation.id)).find((m) => m.id === sent!.id);
    expect(mine?.status).toBe("delivered"); // two ticks: Ben's receipt came back over the mesh
    expect(mine?.road).toBe("mesh");
    expect(atBen.find((m) => m.id === sent!.id)?.road).toBe("mesh");

    const reply = await ben.messenger.sendText(conversation.id, "Here! Two tents over.");
    await settle([asha, ben]);
    expect((await thread(asha, conversation.id)).map((m) => m.body)).toContain("Here! Two tents over.");
    expect((await thread(ben, conversation.id)).find((m) => m.id === reply!.id)?.status).toBe("delivered");

    // Nothing on the radio carried the text, the device ids, or the member ids in the clear.
    const air = Buffer.concat(radio.carried);
    for (const secret of ["Anyone there", "Two tents", asha.deviceId, ben.deviceId, ASHA, BEN]) {
      expect(air.includes(Buffer.from(secret))).toBe(false);
    }

    await ashaMesh.stop();
    await benMesh.stop();
  }, 30_000);

  it("does not carry anything without a pack and a credential (never online)", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const radio = new FakeRadio();
    const runtime = new MeshRuntime({
      userId: ASHA,
      deviceId: asha.deviceId,
      deviceNumber: asha.deviceNumber,
      store: asha.store,
      plugin: radio.plugin("a"),
      crypto: mc,
      api: {
        issueMeshCredential: async () => Promise.reject(new TypeError("Failed to fetch")),
        getOfflinePack: async () => Promise.reject(new TypeError("Failed to fetch")),
      },
      onEnvelope: async () => undefined,
    });
    await runtime.refresh();
    expect(await runtime.start()).toEqual({ state: "unavailable", nearby: 0 });
    expect(asha.store.meshState()?.linkPublicKey).toBeTruthy(); // the key is made and kept for next time
  });
});

/**
 * The iOS plugin's background relay (MS-13), as the page sees it: what it is
 * given, what it hands over when hidden, what it takes back on return. The
 * relay itself (Swift) is tested against packages/mesh in
 * packages/mesh/test/native-relay.test.ts.
 */
class RelayPlugin extends FakePlugin {
  kits: Parameters<NonNullable<UpMeshPlugin["configureRelay"]>>[0][] = [];
  handedOff: Array<{ packet: string; storedAt: number }> = [];
  back: { held: Array<{ packet: string; storedAt: number }>; delivered: string[] } = { held: [], delivered: [] };
  takenBack = 0;
  cleared = 0;
  constructor(name: string, radio: FakeRadio, private readonly onRadio: boolean) {
    super(name, radio);
  }
  override async start() {
    // Off the radio: as if the relay had it.
    if (this.onRadio) return super.start();
    this.on = true;
    return { transports: ["ble"] };
  }
  async configureRelay(kit: Parameters<NonNullable<UpMeshPlugin["configureRelay"]>>[0]) {
    this.kits.push(kit);
  }
  async handoff(o: { held: Array<{ packet: string; storedAt: number }>; seen: string[] }) {
    this.handedOff = o.held;
  }
  async takeBack() {
    this.takenBack++;
    const out = this.back;
    this.back = { held: [], delivered: [] };
    return out;
  }
  async clearRelay() {
    this.cleared++;
  }
}

describe("up-mesh MS-13: the iPhone's background relay, from the page", () => {
  it("gives the relay its link key, credential and pack (no Signal key), hands over what it holds, and delivers what the relay kept, once", async () => {
    const server = new FakeUpServer(people());
    const asha = await addDevice(server, ASHA, { connect: false });
    const ben = await addDevice(server, BEN, { connect: false });
    const radio = new FakeRadio();
    const pack = () => packFor([asha, ben]);
    const online = { value: true };
    const ashaPlugin = new RelayPlugin(asha.deviceId, radio, false);
    const benPlugin = new RelayPlugin(ben.deviceId, radio, true);
    const plugins = new Map([
      [asha.deviceId, ashaPlugin],
      [ben.deviceId, benPlugin],
    ]);
    const plugin = radio.plugin.bind(radio);
    radio.plugin = (name: string) => plugins.get(name) ?? plugin(name);
    const ashaMesh = await offlinePhone(asha, radio, pack, online);
    const benMesh = await offlinePhone(ben, radio, pack, online);
    online.value = false;

    await ashaMesh.start();
    await benMesh.start();
    // The kit: the link key and credential this phone already has, the pack's keys and revocations.
    const state = asha.store.meshState()!;
    expect(ashaPlugin.kits).toHaveLength(1);
    expect(ashaPlugin.kits[0]).toEqual({
      org: ORG,
      device: asha.deviceId,
      linkPrivateKey: state.linkPrivateKey,
      credential: { payload: state.credential!.payload, signature: state.credential!.signature },
      signingKeys: [signerKey],
      revocations: { payload: pack().revocations.payload, signature: pack().revocations.signature },
    });
    expect(ashaPlugin.takenBack).toBe(1); // anything from before this page loaded

    // Asha's iPhone is in a pocket: Ben sends with no link to it, and holds the packets.
    const conversation = await ben.messenger.openDirect(ASHA);
    await ben.messenger.sendText(conversation.id, "Meet at the north gate");
    await settle([ben], 10);
    await benMesh.handoff();
    expect(benPlugin.handedOff.length).toBeGreaterThan(0);

    // The relay on Asha's iPhone received them; Up comes back on screen.
    ashaPlugin.back = { held: [], delivered: benPlugin.handedOff.map((h) => h.packet) };
    ashaPlugin.emit("relayEnded" as never, { held: 0 } as never);
    await settle([asha], 20);
    expect((await thread(asha, conversation.id)).map((m) => m.body)).toEqual(["Meet at the north gate"]);
    expect((await thread(asha, conversation.id))[0]?.road).toBe("mesh");

    // The same packets again (a second take-back): delivered once.
    ashaPlugin.back = { held: [], delivered: benPlugin.handedOff.map((h) => h.packet) };
    expect(await ashaMesh.collectFromRelay()).toBe(0);

    // What the relay held for others is held by the page now, and handed over the next time.
    const relayHeld = benPlugin.handedOff[0]!;
    ashaPlugin.back = { held: [relayHeld], delivered: [] };
    await ashaMesh.collectFromRelay();
    await ashaMesh.handoff();
    expect(ashaPlugin.handedOff.map((h) => h.packet)).toContain(relayHeld.packet);

    // The panic wipe reaches the relay.
    await ashaMesh.stop({ forget: true });
    expect(ashaPlugin.cleared).toBe(1);
    await benMesh.stop();
    expect(benPlugin.cleared).toBe(0);
  }, 30_000);
});
