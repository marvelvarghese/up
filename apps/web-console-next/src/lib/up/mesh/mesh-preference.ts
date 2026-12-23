/**
 * How the person wants the mesh to behave on this phone (up-mesh MS-14):
 * when it runs, over which radios, and whether it carries for others. Kept in
 * the sealed mesh record on the device; the server never learns it.
 */

/**
 * When the mesh runs.
 * - `off`: never.
 * - `offline`: only while Up has no connection to the server. Saves battery, but with signal this
 *   phone carries nothing for people nearby.
 * - `always` (the default, as before MS-14): whenever Up is open, so a phone with signal bridges and
 *   relays for people nearby who have none.
 */
export type MeshMode = "off" | "offline" | "always";

export interface MeshPreference {
  mode: MeshMode;
  /** The local network (Wi-Fi and hotspots). */
  wifi: boolean;
  bluetooth: boolean;
  /** Relay and hold messages for other people. */
  relay: boolean;
  /** iPhone: keep relaying over Bluetooth while Up is off screen (MS-13). */
  backgroundRelay: boolean;
}

export const DEFAULT_MESH_PREFERENCE: MeshPreference = {
  mode: "always",
  wifi: true,
  bluetooth: true,
  relay: true,
  backgroundRelay: true,
};

export const MESH_MODES: readonly MeshMode[] = ["off", "offline", "always"];

/** A stored preference made whole: anything missing or malformed takes its default. */
export function normalizeMeshPreference(stored: unknown): MeshPreference {
  const s = (stored && typeof stored === "object" ? stored : {}) as Partial<Record<keyof MeshPreference, unknown>>;
  const flag = (key: Exclude<keyof MeshPreference, "mode">) => (typeof s[key] === "boolean" ? (s[key] as boolean) : DEFAULT_MESH_PREFERENCE[key]);
  return {
    mode: MESH_MODES.includes(s.mode as MeshMode) ? (s.mode as MeshMode) : DEFAULT_MESH_PREFERENCE.mode,
    wifi: flag("wifi"),
    bluetooth: flag("bluetooth"),
    relay: flag("relay"),
    backgroundRelay: flag("backgroundRelay"),
  };
}

export type MeshTransportName = "lan" | "ble";

/** The radios the person left on, as the native plugin names them. */
export function meshTransports(preference: Pick<MeshPreference, "wifi" | "bluetooth">): MeshTransportName[] {
  return [...(preference.wifi ? (["lan"] as const) : []), ...(preference.bluetooth ? (["ble"] as const) : [])];
}

/** Whether the mesh should be running now. `online`: Up's connection to the server is open. */
export function meshShouldRun(preference: MeshPreference, online: boolean): boolean {
  if (preference.mode === "off" || meshTransports(preference).length === 0) return false;
  return preference.mode === "always" || !online;
}

/** The iPhone's background relay carries for others, so it runs only while relaying is on. */
export function backgroundRelayWanted(preference: MeshPreference): boolean {
  return preference.relay && preference.backgroundRelay;
}
