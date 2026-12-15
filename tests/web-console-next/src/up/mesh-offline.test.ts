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
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread, type TestDevice } from "./chat-harness";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "../../../../packages/crypto/pkg");
const glue = (await import(path.join(pkg, "up_crypto.js"))) as CryptoModule & { initSync(o: { module: Buffer }): void };
glue.initSync({ module: readFileSync(path.join(pkg, "up_crypto_bg.wasm")) });
const mc = meshCrypto(glue);

const ORG_UUID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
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
  started(): void {
    const up = [...this.plugins.values()].filter((p) => p.on);
    if (up.length !== 2) return;
    const [a, b] = up as [FakePlugin, FakePlugin];
    setTimeout(() => {
      b.emit("peerUp", { peer: a.name, initiator: false, mtu: 185, transport: "lan" });
      a.emit("peerUp", { peer: b.name, initiator: true, mtu: 185, transport: "lan" });
    }, 0);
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
async function offlinePhone(device: TestDevice, radio: FakeRadio, pack: () => OfflinePackResponse, online: { value: boolean }) {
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
    api: {
      // Fetched while online, before the internet went.
      issueMeshCredential: async (deviceId, body) => {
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
    onEnvelope: (envelope) => messenger.receive(envelope),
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

afterEach(() => stopAll());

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
    const server = new FakeUpServer();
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
    const server = new FakeUpServer();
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
