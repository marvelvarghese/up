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

export interface UpMeshPlugin {
  /** Default: every transport the phone has (`lan`, `ble`). Resolves with the ones that started. */
  start(options?: { transports?: Array<"lan" | "ble"> }): Promise<{ transports: string[] }>;
  stop(): Promise<void>;
  send(options: { peer: string; data: string }): Promise<void>;
  /** Drop a connection the page has closed (a refused credential, a broken frame), so the phones can try again. */
  disconnect(options: { peer: string }): Promise<void>;
  addListener(event: "peerUp", listener: (e: PeerUpEvent) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "peerDown", listener: (e: { peer: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "frame", listener: (e: { peer: string; data: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "error", listener: (e: { message: string }) => void): Promise<{ remove(): Promise<void> }>;
}

/** The plugin in the native app; null on the web, where there is no radio to reach. */
export async function nativeMeshPlugin(): Promise<UpMeshPlugin | null> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform()) return null;
  return registerPlugin<UpMeshPlugin>("UpMesh");
}
