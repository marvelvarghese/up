/**
 * up-mesh MS-14: the person's say over the mesh.
 *
 * The preference (when the mesh runs, which radios, relaying) is kept in the
 * sealed message store and honoured by the real MeshRuntime over the real
 * packages/mesh and its WebAssembly crypto; MeshControl starts and stops the
 * mesh from it and from the connection. Between phones: a fake radio that
 * records what the native plugin was asked to do.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OfflinePackResponse } from "@saas/contracts/messaging";
import { meshCrypto, type CryptoModule } from "@saas/mesh";
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore } from "@web-console-next/lib/up/message-store";
import { MeshControl } from "@web-console-next/lib/up/mesh/mesh-control";
import { describeCredential, describeHeld, describePack, describePermission, summarizeMesh } from "@web-console-next/lib/up/mesh/mesh-describe";
import {
  DEFAULT_MESH_PREFERENCE,
  backgroundRelayWanted,
  meshShouldRun,
  meshTransports,
  normalizeMeshPreference,
} from "@web-console-next/lib/up/mesh/mesh-preference";
import { MeshRuntime } from "@web-console-next/lib/up/mesh/mesh-runtime";
import type { MeshPermissions, PeerUpEvent, RelayKit, UpMeshPlugin } from "@web-console-next/lib/up/mesh/plugin";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "../../../../packages/crypto/pkg");
const glue = (await import(path.join(pkg, "up_crypto.js"))) as CryptoModule & { initSync(o: { module: Buffer }): void };
glue.initSync({ module: readFileSync(path.join(pkg, "up_crypto_bg.wasm")) });
const mc = meshCrypto(glue);

const ORG = "org_settings";
const signer = generateKeyPairSync("ed25519");
const signerKey = {
  keyId: "msk_test",
  publicKey: Buffer.from(signer.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
};
function signed(claims: object) {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { payload, signature: sign(null, Buffer.from(payload, "ascii"), signer.privateKey).toString("base64url") };
}

const PHONES = [
  { name: "asha", userId: "usr_asha", deviceId: "dev_asha", deviceNumber: 1 },
  { name: "ben", userId: "usr_ben", deviceId: "dev_ben", deviceNumber: 1 },
] as const;

function pack(): OfflinePackResponse {
  const revocations = { v: 1 as const, org: ORG, kid: signerKey.keyId, iat: 1, devices: [] };
  return {
    org: ORG,
    generatedAt: new Date().toISOString(),
    signingKeys: [signerKey],
    devices: PHONES.map((p, i) => ({
      userId: p.userId,
      deviceId: p.deviceId,
      deviceNumber: p.deviceNumber,
      registrationId: 1000 + i,
      identityKey: "AA==",
      signedPreKey: { keyId: 1, publicKey: "AA==", signature: "AA==" },
      kyberLastResortPreKey: { keyId: 2, publicKey: "AA==", signature: "AA==" },
    })),
    revocations: { ...signed(revocations), claims: revocations },
  };
}

/** Every started plugin is in range of every other, on the radios both have on. */
class Radio {
  readonly plugins: RecordingPlugin[] = [];
  private readonly linked = new Set<string>();
  link(): void {
    const up = this.plugins.filter((p) => p.transports.length > 0);
    for (const a of up) {
      for (const b of up) {
        const pair = [a.name, b.name].sort().join("|");
        if (a === b || this.linked.has(pair) || !a.transports.some((t) => b.transports.includes(t))) continue;
        this.linked.add(pair);
        setTimeout(() => {
          b.emit("peerUp", { peer: a.name, initiator: false, mtu: 185, transport: "lan" });
          a.emit("peerUp", { peer: b.name, initiator: true, mtu: 185, transport: "lan" });
        }, 0);
      }
    }
  }
  unlink(name: string): void {
    for (const pair of [...this.linked]) if (pair.split("|").includes(name)) this.linked.delete(pair);
  }
  deliver(from: string, to: string, data: string): void {
    setTimeout(() => this.plugins.find((p) => p.name === to)?.emit("frame", { peer: from, data }), 0);
  }
}

/** What apps/mobile's UpMesh does, in memory, with a record of what it was asked. */
class RecordingPlugin implements UpMeshPlugin {
  /** The radios it is running on; empty when stopped. */
  transports: string[] = [];
  starts: string[][] = [];
  stops = 0;
  kits: RelayKit[] = [];
  cleared = 0;
  opened = 0;
  permission: MeshPermissions = { bluetooth: "granted", localNetwork: "unknown" };
  private readonly handlers = new Map<string, Array<(e: never) => void>>();
  constructor(
    readonly name: string,
    private readonly radio: Radio,
  ) {
    radio.plugins.push(this);
  }
  async start(options?: { transports?: Array<"lan" | "ble"> }) {
    this.radio.unlink(this.name);
    this.transports = options?.transports ?? ["lan", "ble"];
    this.starts.push([...this.transports]);
    this.radio.link();
    return { transports: [...this.transports] };
  }
  async stop() {
    this.stops++;
    this.transports = [];
    this.radio.unlink(this.name);
  }
  async send(o: { peer: string; data: string }) {
    this.radio.deliver(this.name, o.peer, o.data);
  }
  async disconnect() {}
  async configureRelay(kit: RelayKit) {
    this.kits.push(kit);
  }
  async handoff() {}
  async takeBack() {
    return { held: [], delivered: [] };
  }
  async clearRelay() {
    this.cleared++;
  }
  async permissions() {
    return this.permission;
  }
  async openSettings() {
    this.opened++;
  }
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

const runtimes: MeshRuntime[] = [];
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop();
});

async function phone(index: 0 | 1, radio: Radio, options: { store?: MessageStore; online?: { value: boolean } } = {}) {
  const who = PHONES[index];
  const backend = memoryBackend();
  const store = options.store ?? (await MessageStore.open(backend, `test.mesh.${who.name}`));
  const plugin = new RecordingPlugin(who.deviceId, radio);
  const online = options.online ?? { value: true };
  const calls = { credential: 0, pack: 0, bridge: 0 };
  const runtime = new MeshRuntime({
    userId: who.userId,
    deviceId: who.deviceId,
    deviceNumber: who.deviceNumber,
    store,
    plugin,
    crypto: mc,
    api: {
      issueMeshCredential: async (deviceId, body) => {
        if (!online.value) throw new TypeError("Failed to fetch");
        calls.credential++;
        const now = Math.floor(Date.now() / 1000);
        const claims = { v: 1 as const, org: ORG, user: who.userId, device: deviceId, identityKey: "AA==", linkKey: body.linkKey, kid: signerKey.keyId, iat: now, exp: now + 14 * 86_400 };
        return { ...signed(claims), claims };
      },
      getOfflinePack: async () => {
        if (!online.value) throw new TypeError("Failed to fetch");
        calls.pack++;
        return pack();
      },
      bridge: async (body) => {
        calls.bridge++;
        return { results: body.packets.map(() => "delivered" as const) };
      },
    },
    onEnvelope: async () => undefined,
  });
  runtimes.push(runtime);
  return { who, store, backend, plugin, runtime, online, calls };
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await tick(10);
  expect(check()).toBe(true);
}

describe("MS-14: the preference", () => {
  it("defaults to: whenever Up is open (as before MS-14), both radios, relaying, the background relay", () => {
    expect(DEFAULT_MESH_PREFERENCE).toEqual({ mode: "always", wifi: true, bluetooth: true, relay: true, backgroundRelay: true });
    expect(normalizeMeshPreference(undefined)).toEqual(DEFAULT_MESH_PREFERENCE);
    // Anything malformed takes its default; what is well-formed is kept.
    expect(normalizeMeshPreference({ mode: "sometimes", wifi: "yes", bluetooth: false })).toEqual({ ...DEFAULT_MESH_PREFERENCE, bluetooth: false });
  });

  it("decides when the mesh runs", () => {
    const p = DEFAULT_MESH_PREFERENCE;
    expect(meshShouldRun({ ...p, mode: "off" }, false)).toBe(false);
    expect(meshShouldRun({ ...p, mode: "off" }, true)).toBe(false);
    expect(meshShouldRun({ ...p, mode: "offline" }, false)).toBe(true);
    expect(meshShouldRun({ ...p, mode: "offline" }, true)).toBe(false);
    expect(meshShouldRun({ ...p, mode: "always" }, true)).toBe(true);
    expect(meshShouldRun({ ...p, mode: "always" }, false)).toBe(true);
    // With both radios off there is nothing to run on.
    expect(meshShouldRun({ ...p, mode: "always", wifi: false, bluetooth: false }, false)).toBe(false);
    expect(meshTransports({ wifi: true, bluetooth: false })).toEqual(["lan"]);
    expect(meshTransports({ wifi: false, bluetooth: true })).toEqual(["ble"]);
    expect(backgroundRelayWanted({ ...p, relay: false })).toBe(false);
    expect(backgroundRelayWanted({ ...p, backgroundRelay: false })).toBe(false);
  });

  it("is kept in the sealed store, survives the store being opened again, and a fresh credential does not undo it", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    expect(a.runtime.preference()).toEqual(DEFAULT_MESH_PREFERENCE);
    await a.runtime.setPreference({ mode: "offline", bluetooth: false });
    await a.runtime.refresh({ force: true });
    expect(a.runtime.preference()).toMatchObject({ mode: "offline", bluetooth: false, wifi: true });

    // Sealed like everything else: nothing of it is readable in what the backend holds.
    const raw = JSON.stringify(await a.backend.get("mesh", "self"), (_k, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v instanceof ArrayBuffer ? Buffer.from(v).toString("latin1") : v));
    expect(raw).not.toContain("offline");
    expect(raw).not.toContain("backgroundRelay");

    const again = await MessageStore.open(a.backend, "test.mesh.asha");
    expect(again.meshState()?.preference).toMatchObject({ mode: "offline", bluetooth: false });
    const reopened = await phone(0, new Radio(), { store: again });
    expect(reopened.runtime.preference().mode).toBe("offline");
  });

  it("a store from before MS-14 (no preference in its mesh record) opens with the defaults", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    const old = { ...a.store.meshState()! };
    delete old.preference;
    await a.store.commit({ mesh: old });
    const again = await MessageStore.open(a.backend, "test.mesh.asha");
    expect(again.meshState()).not.toHaveProperty("preference");
    expect((await phone(0, new Radio(), { store: again })).runtime.preference()).toEqual(DEFAULT_MESH_PREFERENCE);
  });
});

describe("MS-14: the runtime honours the preference", () => {
  it("starts only the radios left on, and does not start with none", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    await a.runtime.setPreference({ bluetooth: false });
    expect((await a.runtime.start()).state).toBe("on");
    expect(a.plugin.starts).toEqual([["lan"]]);
    expect(a.runtime.activeTransports()).toEqual(["lan"]);
    await a.runtime.stop();

    await a.runtime.setPreference({ wifi: false });
    expect((await a.runtime.start()).state).toBe("off");
    expect(a.plugin.starts).toHaveLength(1);
    expect(a.runtime.activeTransports()).toEqual([]);
  });

  it("a radio switched while running restarts the plugin on the new set, and the phones link again", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    const b = await phone(1, radio);
    await a.runtime.refresh();
    await b.runtime.refresh();
    await a.runtime.start();
    await b.runtime.start();
    await until(() => a.runtime.status.nearby === 1 && b.runtime.status.nearby === 1);
    // Who is in reach, as the offline pack names them.
    expect(a.runtime.nearbyPeople()).toEqual([{ deviceId: "dev_ben", userId: "usr_ben" }]);

    await a.runtime.setPreference({ wifi: false });
    expect(a.plugin.starts).toEqual([["lan", "ble"], ["ble"]]);
    expect(a.runtime.running).toBe(true);
    await until(() => a.runtime.status.nearby === 1);
  });

  it("the relay switch reaches the node, and what the phone holds for others is counted", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    await a.runtime.setPreference({ relay: false });
    await a.runtime.start();
    expect(a.runtime.heldForOthers()).toEqual({ messages: 0, bytes: 0 });
    // Not running: nothing is held, whatever the preference.
    await a.runtime.stop();
    expect(a.runtime.heldForOthers()).toEqual({ messages: 0, bytes: 0 });
  });

  it("iPhone: the background relay is given its kit only while relaying and the background relay are on", async () => {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    await a.runtime.setPreference({ backgroundRelay: false });
    await a.runtime.start();
    expect(a.plugin.kits).toHaveLength(0);

    await a.runtime.setPreference({ backgroundRelay: true });
    expect(a.plugin.kits).toHaveLength(1);
    expect(a.plugin.cleared).toBe(0);

    // Relaying off: the relay forgets its key and what it held, and a refresh does not give them back.
    await a.runtime.setPreference({ relay: false });
    expect(a.plugin.cleared).toBe(1);
    await a.runtime.refresh({ force: true });
    expect(a.plugin.kits).toHaveLength(1);
  });

  it("says until when the credential is good and when the offline keys were fetched; Refresh now fetches both again", async () => {
    const radio = new Radio();
    const online = { value: false };
    const a = await phone(0, radio, { online });
    expect(await a.runtime.refresh()).toBe(false); // never online: nothing to show yet
    expect(a.runtime.readiness()).toEqual({ credentialExpiresAt: null, packFetchedAt: null });

    online.value = true;
    const before = Date.now();
    expect(await a.runtime.refresh()).toBe(true);
    const ready = a.runtime.readiness();
    expect(ready.credentialExpiresAt! - before).toBeGreaterThan(13 * 86_400_000);
    expect(ready.packFetchedAt).toBeGreaterThanOrEqual(before);
    expect(a.calls).toMatchObject({ credential: 1, pack: 1 });

    expect(await a.runtime.refresh()).toBe(true); // nothing is due
    expect(a.calls).toMatchObject({ credential: 1, pack: 1 });
    expect(await a.runtime.refresh({ force: true })).toBe(true);
    expect(a.calls).toMatchObject({ credential: 2, pack: 2 });

    const kept = a.runtime.readiness();
    online.value = false;
    expect(await a.runtime.refresh({ force: true })).toBe(false);
    expect(a.runtime.readiness()).toEqual(kept); // what it had is kept
  });
});

describe("MS-14: MeshControl runs the mesh as the person asked", () => {
  function timers() {
    const pending: Array<{ id: number; run: () => void }> = [];
    let next = 1;
    return {
      setTimer: (run: () => void) => {
        pending.push({ id: next, run });
        return next++;
      },
      clearTimer: (id: unknown) => {
        const i = pending.findIndex((p) => p.id === id);
        if (i >= 0) pending.splice(i, 1);
      },
      fire: () => pending.splice(0).forEach((p) => p.run()),
      count: () => pending.length,
    };
  }

  async function controlled(options: { deviceOffline?: boolean } = {}) {
    const radio = new Radio();
    const a = await phone(0, radio);
    await a.runtime.refresh();
    const t = timers();
    const control = new MeshControl({
      runtime: a.runtime,
      plugin: a.plugin,
      platform: "ios",
      deviceOffline: () => options.deviceOffline === true,
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    });
    return { ...a, t, control };
  }

  it("the default, as before MS-14: the mesh runs whenever Up is open, with a connection or without", async () => {
    const { control, runtime, plugin } = await controlled();
    control.setConnection("connecting");
    await control.apply();
    expect(runtime.running).toBe(true); // no waiting: it is wanted either way
    expect(plugin.starts).toEqual([["lan", "ble"]]);
    await control.connected();
    expect(runtime.running).toBe(true); // online: this phone bridges and relays for people nearby
    expect(plugin.stops).toBe(0);
    expect(summarizeMesh(control.snapshot())).toMatchObject({ state: "on" });
  });

  it("only with no connection: starts once Up has been without a connection for a moment, stops when it is back", async () => {
    const { control, runtime, plugin, t } = await controlled();
    await runtime.setPreference({ mode: "offline" }); // as stored from an earlier visit to the page
    control.setConnection("connecting");
    await control.apply();
    expect(runtime.running).toBe(false); // the socket may be about to open: wait
    expect(t.count()).toBe(1);

    // The connection came straight back: the radios never started.
    control.setConnection("open");
    await control.apply();
    expect(t.count()).toBe(0);
    expect(plugin.starts).toHaveLength(0);
    expect(summarizeMesh(control.snapshot())).toMatchObject({ state: "standby", title: "Standing by" });

    // It drops and stays down.
    control.setConnection("waiting" as never);
    t.fire();
    await control.apply();
    expect(runtime.running).toBe(true);
    expect(summarizeMesh(control.snapshot())).toMatchObject({ state: "on" });

    // Back online: what it held for others goes to the server first, then the mesh stops.
    await control.connected();
    expect(runtime.running).toBe(false);
    expect(plugin.stops).toBeGreaterThan(0);
  });

  it("only with no connection: starts at once when the device itself says it has no network", async () => {
    const { control, runtime, t } = await controlled({ deviceOffline: true });
    await runtime.setPreference({ mode: "offline" });
    control.setConnection("connecting");
    await control.apply();
    expect(t.count()).toBe(0);
    expect(runtime.running).toBe(true);
  });

  it("each choice is honoured, and a change takes effect at once", async () => {
    const { control, runtime, plugin, t } = await controlled();
    await control.setPreference({ mode: "offline" });
    control.setConnection("open");
    await control.apply();
    expect(runtime.running).toBe(false);

    await control.setPreference({ mode: "always" });
    expect(runtime.running).toBe(true);
    expect(control.snapshot()).toMatchObject({ online: true, transports: ["lan", "ble"], preference: { mode: "always" } });

    await control.setPreference({ mode: "off" });
    expect(runtime.running).toBe(false);
    expect(summarizeMesh(control.snapshot()).state).toBe("off");
    control.setConnection("connecting");
    t.fire();
    await control.apply();
    expect(runtime.running).toBe(false); // off means off, with no connection too

    await control.setPreference({ mode: "offline" });
    expect(runtime.running).toBe(true); // still no connection

    // Both radios off: nothing to run on.
    await control.setPreference({ wifi: false, bluetooth: false });
    expect(runtime.running).toBe(false);
    expect(summarizeMesh(control.snapshot()).detail).toMatch(/Wi-Fi and Bluetooth are both off/);
    await control.setPreference({ bluetooth: true });
    expect(runtime.running).toBe(true);
    expect(plugin.starts.at(-1)).toEqual(["ble"]);
  });

  it("the choice is honoured at start-up: a phone set to only-with-no-connection does not start with one, one set to off does not start without", async () => {
    const first = await controlled();
    await first.control.setPreference({ mode: "offline" });
    await first.runtime.stop();
    first.control.dispose();

    // The app starts again on the same store.
    const radio = new Radio();
    const again = await phone(0, radio, { store: await MessageStore.open(first.backend, "test.mesh.asha") });
    const control = new MeshControl({ runtime: again.runtime, plugin: again.plugin, platform: "android" });
    control.setConnection("open");
    await control.apply();
    expect(again.runtime.running).toBe(false);
    expect(again.plugin.starts).toHaveLength(0);

    await control.setPreference({ mode: "off" });
    await again.runtime.stop();
    control.dispose();
    const third = await phone(0, new Radio(), { store: await MessageStore.open(first.backend, "test.mesh.asha") });
    const t = timers();
    const offControl = new MeshControl({ runtime: third.runtime, plugin: third.plugin, platform: "android", setTimer: t.setTimer, clearTimer: t.clearTimer });
    offControl.setConnection("connecting");
    t.fire();
    await offControl.apply();
    expect(third.runtime.running).toBe(false);
    expect(third.plugin.starts).toHaveLength(0);
  });

  it("tells its listeners, reports permissions and opens the system's settings", async () => {
    const { control, plugin } = await controlled();
    let told = 0;
    const off = control.subscribe(() => told++);
    await control.setPreference({ mode: "off" });
    expect(told).toBeGreaterThan(0);
    off();

    plugin.permission = { bluetooth: "denied", localNetwork: "unknown" };
    expect(await control.permissions()).toEqual({ bluetooth: "denied", localNetwork: "unknown" });
    expect(await control.openSystemSettings()).toBe(true);
    expect(plugin.opened).toBe(1);

    // A build whose native half cannot say: the page shows that, and does not break.
    const bare = new MeshControl({ runtime: control["d"].runtime, plugin: {}, platform: "android" });
    expect(await bare.permissions()).toBeNull();
    expect(await bare.openSystemSettings()).toBe(false);
    bare.dispose();
  });

  it("Refresh now reports whether the server was reached", async () => {
    const { control, online, calls } = await controlled();
    expect(await control.refreshNow()).toBe(true);
    expect(calls.credential).toBe(2);
    online.value = false;
    expect(await control.refreshNow()).toBe(false);
  });
});

describe("MS-14: the words on the page", () => {
  const base = { preference: { ...DEFAULT_MESH_PREFERENCE, mode: "offline" as const }, online: false };
  it("names the mesh's state: on, off, not ready, standing by", () => {
    expect(summarizeMesh({ ...base, status: { state: "on", nearby: 0 } })).toMatchObject({ state: "on", detail: "No one in reach yet." });
    expect(summarizeMesh({ ...base, status: { state: "on", nearby: 2 } }).detail).toBe("2 devices in reach.");
    expect(summarizeMesh({ ...base, status: { state: "unavailable", nearby: 0 } })).toMatchObject({ state: "not-ready", title: "Not ready" });
    expect(summarizeMesh({ ...base, online: true, status: { state: "off", nearby: 0 } }).state).toBe("standby");
    expect(summarizeMesh({ ...base, preference: { ...DEFAULT_MESH_PREFERENCE, mode: "off" }, status: { state: "off", nearby: 0 } })).toMatchObject({ state: "off", title: "Off" });
  });

  it("says what each permission state means, and where iOS cannot say", () => {
    expect(describePermission("bluetooth", "granted", "ios")).toEqual({ text: "Allowed", problem: false });
    expect(describePermission("bluetooth", "denied", "android").problem).toBe(true);
    expect(describePermission("bluetooth", "prompt", "android").text).toMatch(/Not asked yet/);
    expect(describePermission("localNetwork", "unknown", "ios").text).toMatch(/iOS doesn't tell apps/);
    expect(describePermission("bluetooth", "unsupported", "android").text).toMatch(/no Bluetooth LE/);
    expect(describePermission("bluetooth", null, "android").problem).toBe(false);
  });

  it("says how ready the phone is to go offline, and what it holds", () => {
    const now = Date.UTC(2026, 11, 23, 12);
    expect(describeCredential(null, now)).toMatchObject({ problem: true });
    expect(describeCredential(now - 1, now).text).toMatch(/^Expired/);
    expect(describeCredential(now + 10 * 86_400_000 + 5, now)).toMatchObject({ problem: false });
    expect(describeCredential(now + 10 * 86_400_000 + 5, now).text).toMatch(/^Valid until .* \(10 days left\)$/);
    expect(describeCredential(now + 3_600_000, now).text).toMatch(/less than a day left/);
    expect(describePack(null).problem).toBe(true);
    expect(describePack(now).problem).toBe(false);
    const size = (n: number) => `${n} B`;
    expect(describeHeld({ messages: 0, bytes: 0 }, size)).toBe("Holding nothing for others right now.");
    expect(describeHeld({ messages: 1, bytes: 300 }, size)).toMatch(/^Holding 1 message \(300 B\) for others\./);
    expect(describeHeld({ messages: 4, bytes: 2048 }, size)).toMatch(/^Holding 4 messages \(2048 B\)/);
  });
});

describe("MS-14: the native plugin, as the page holds it", () => {
  // Capacitor's plugin object is a Proxy that answers every property with a function, `then` included.
  const capacitorLike = () =>
    new Proxy({} as UpMeshPlugin, {
      get: (_target, prop) => (prop === "start" ? async () => ({ transports: ["ble"] }) : () => new Promise(() => undefined)),
    });

  it("is a plain object, so awaiting it settles (a Capacitor proxy is taken for a thenable and never does)", async () => {
    const { plain } = await import("@web-console-next/lib/up/mesh/plugin");
    const wrapped = await Promise.race([(async () => plain(capacitorLike(), true))(), tick(200).then(() => "never settled" as const)]);
    expect(wrapped).not.toBe("never settled");
    const plugin = wrapped as UpMeshPlugin;
    expect("then" in plugin).toBe(false);
    expect(await plugin.start()).toEqual({ transports: ["ble"] });
    // The relay's methods only where there is a relay (the iPhone).
    expect(typeof plugin.configureRelay).toBe("function");
    expect(plain(capacitorLike(), false).configureRelay).toBeUndefined();
    expect(typeof plain(capacitorLike(), false).permissions).toBe("function");
  });
});
