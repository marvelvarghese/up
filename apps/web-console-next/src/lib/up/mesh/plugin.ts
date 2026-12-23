/**
 * The native mesh plugin's interface (`UpMesh`, up-mesh MS-6): the iOS and
 * Android halves in apps/mobile move bytes and report peers; every rule is in
 * packages/mesh. Data crosses the bridge as base64.
 */

export interface PeerUpEvent {
  peer: string;
  /** This side dialled (the BLE central, the TCP client): it starts the handshake. */
  initiator: boolean;
  mtu: number;
  transport: "lan" | "ble";
}

/**
 * What the iPhone's background relay links with (MS-13): this phone's link
 * key and credential, and the pack's signing keys and revocation list. No
 * Signal key: the relay opens no envelope.
 */
export interface RelayKit {
  org: string;
  device: string;
  linkPrivateKey: string;
  credential: { payload: string; signature: string };
  signingKeys: Array<{ keyId: string; publicKey: string }>;
  revocations: { payload: string; signature: string } | null;
}

/** A packet held for another phone, in base64, with when it was stored (ms). */
export interface RelayHeld {
  packet: string;
  storedAt: number;
}

/**
 * What the system lets Up use (MS-14). `prompt`: not asked yet. `unknown`:
 * the system does not say (iOS has no way to ask about the local network).
 */
export type MeshPermissionState = "granted" | "denied" | "prompt" | "unsupported" | "unknown";

export interface MeshPermissions {
  bluetooth: MeshPermissionState;
  localNetwork: MeshPermissionState;
}

export interface UpMeshPlugin {
  /** Default: every transport the phone has (`lan`, `ble`). Resolves with the ones that started. */
  start(options?: { transports?: Array<"lan" | "ble"> }): Promise<{ transports: string[] }>;
  stop(): Promise<void>;
  send(options: { peer: string; data: string }): Promise<void>;
  /** Drop a connection the page has closed (a refused credential, a broken frame), so the phones can try again. */
  disconnect(options: { peer: string }): Promise<void>;
  /** iOS (MS-13): what the background relay links with. */
  configureRelay?(kit: RelayKit): Promise<void>;
  /** iOS: what the page holds for others, before it is suspended. */
  handoff?(options: { held: RelayHeld[]; seen: string[] }): Promise<void>;
  /** iOS: what the relay held for others, and the envelope packets (base64) that arrived for this phone. */
  takeBack?(): Promise<{ held: RelayHeld[]; delivered: string[] }>;
  /** iOS: the relay forgets everything (the panic wipe). */
  clearRelay?(): Promise<void>;
  /** MS-14: what the system lets Up use, without asking for anything. */
  permissions?(): Promise<MeshPermissions>;
  /** MS-14: Up's page in the system's settings, where permissions are changed. */
  openSettings?(): Promise<void>;
  addListener(event: "peerUp", listener: (e: PeerUpEvent) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "peerDown", listener: (e: { peer: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "frame", listener: (e: { peer: string; data: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "error", listener: (e: { message: string }) => void): Promise<{ remove(): Promise<void> }>;
  /** iOS: Up is back on screen and the relay has let go of the radio; call takeBack. */
  addListener(event: "relayEnded", listener: (e: { held: number }) => void): Promise<{ remove(): Promise<void> }>;
}

/** The plugin in the native app; null on the web, where there is no radio to reach. */
export async function nativeMeshPlugin(): Promise<UpMeshPlugin | null> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform()) return null;
  const plugin = registerPlugin<UpMeshPlugin>("UpMesh");
  // Only iOS has the background relay (MS-13); Android keeps the page running.
  return plain(plugin, Capacitor.getPlatform() === "ios");
}

/**
 * The plugin as a plain object. Capacitor's own is a Proxy that answers every
 * property with a function, `then` included, so a promise that resolves with
 * it (any `await` of it) takes it for a thenable and never settles. Without
 * `relay`, the relay's methods are left out (they are optional: the runtime
 * then skips the relay).
 */
export function plain(plugin: UpMeshPlugin, relay: boolean): UpMeshPlugin {
  return {
    start: (o) => plugin.start(o),
    stop: () => plugin.stop(),
    send: (o) => plugin.send(o),
    disconnect: (o) => plugin.disconnect(o),
    permissions: () => plugin.permissions!(),
    openSettings: () => plugin.openSettings!(),
    ...(relay
      ? {
          configureRelay: (kit: RelayKit) => plugin.configureRelay!(kit),
          handoff: (o: { held: RelayHeld[]; seen: string[] }) => plugin.handoff!(o),
          takeBack: () => plugin.takeBack!(),
          clearRelay: () => plugin.clearRelay!(),
        }
      : {}),
    addListener: ((event: string, listener: (e: never) => void) =>
      (plugin.addListener as (e: string, l: (e: never) => void) => Promise<{ remove(): Promise<void> }>)(event, listener)) as UpMeshPlugin["addListener"],
  };
}

/** The panic wipe: the iPhone's relay forgets its key and what it held, whether or not the mesh started this time. */
export async function clearNativeRelay(): Promise<void> {
  const plugin = await nativeMeshPlugin();
  await plugin?.clearRelay?.().catch(() => undefined);
}
