/**
 * The words Settings → Mesh shows (up-mesh MS-14), kept apart from the page
 * so they can be tested without one.
 */

import type { MeshSnapshot } from "./mesh-control";
import { meshTransports, type MeshMode } from "./mesh-preference";
import type { MeshPermissionState } from "./plugin";

/** on: running. standby: will start when the connection goes. not-ready: no credential or offline keys yet. off: the person's choice. */
export type MeshHeadline = "on" | "standby" | "not-ready" | "off";

export interface MeshSummary {
  state: MeshHeadline;
  title: string;
  detail: string;
}

export function summarizeMesh(s: Pick<MeshSnapshot, "status" | "preference" | "online">): MeshSummary {
  const { status, preference } = s;
  if (preference.mode === "off") {
    return { state: "off", title: "Off", detail: "This phone is not on the mesh. Messages need the internet." };
  }
  if (meshTransports(preference).length === 0) {
    return { state: "off", title: "Off", detail: "Wi-Fi and Bluetooth are both off for the mesh. Turn one on below for it to run." };
  }
  if (status.state === "on") {
    const n = status.nearby;
    return {
      state: "on",
      title: "On",
      detail: n === 0 ? "No one in reach yet." : `${n} ${n === 1 ? "device" : "devices"} in reach.`,
    };
  }
  if (status.state === "unavailable") {
    return {
      state: "not-ready",
      title: "Not ready",
      detail: "This phone has no valid mesh credential or offline keys. Connect to the internet once, then tap Refresh now.",
    };
  }
  if (preference.mode === "offline" && s.online) {
    return { state: "standby", title: "Standing by", detail: "You're online. The mesh starts by itself when Up loses its connection." };
  }
  return { state: "standby", title: "Starting", detail: "The mesh is starting." };
}

export const MESH_MODE_CHOICES: ReadonlyArray<{ id: MeshMode; label: string; detail: string }> = [
  { id: "always", label: "Whenever Up is open", detail: "With signal too, so this phone carries messages for people nearby who have none." },
  {
    id: "offline",
    label: "Only with no connection",
    detail: "Saves battery. While this phone has signal it carries nothing for people nearby.",
  },
  { id: "off", label: "Off", detail: "Never use the mesh." },
];

export function describePermission(kind: "bluetooth" | "localNetwork", state: MeshPermissionState | null, platform: "ios" | "android"): { text: string; problem: boolean } {
  switch (state) {
    case "granted":
      return { text: "Allowed", problem: false };
    case "denied":
      return { text: "Not allowed. Change it in the system's settings.", problem: true };
    case "prompt":
      return { text: "Not asked yet. The system asks when the mesh first starts.", problem: false };
    case "unsupported":
      return { text: kind === "bluetooth" ? "This phone has no Bluetooth LE." : "Not available on this phone.", problem: true };
    case "unknown":
      return {
        text: platform === "ios" ? "iOS doesn't tell apps. Check Local Network in the system's settings." : "The system doesn't say. Check the system's settings.",
        problem: false,
      };
    default:
      return { text: "Permission state not available.", problem: false };
  }
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Until when the mesh credential is good. */
export function describeCredential(expiresAt: number | null, now: number): { text: string; problem: boolean } {
  if (expiresAt === null) return { text: "None yet. Connect to the internet once.", problem: true };
  if (expiresAt <= now) return { text: `Expired ${when(expiresAt)}. Refresh while online.`, problem: true };
  const days = Math.floor((expiresAt - now) / 86_400_000);
  return { text: `Valid until ${when(expiresAt)} (${days < 1 ? "less than a day" : days === 1 ? "1 day" : `${days} days`} left)`, problem: false };
}

/** When the offline keys (the pack) were last fetched. */
export function describePack(fetchedAt: number | null): { text: string; problem: boolean } {
  return fetchedAt === null ? { text: "Never. Connect to the internet once.", problem: true } : { text: when(fetchedAt), problem: false };
}

export function describeHeld(held: { messages: number; bytes: number }, size: (bytes: number) => string): string {
  if (held.messages === 0 && held.bytes === 0) return "Holding nothing for others right now.";
  const n = held.messages;
  return `Holding ${n} ${n === 1 ? "message" : "messages"} (${size(held.bytes)}) for others. They stay encrypted; this phone can't read them.`;
}
