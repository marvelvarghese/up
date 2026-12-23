/**
 * The words Settings → Mesh shows (up-mesh MS-14), kept apart from the page
 * so they can be tested without one.
 */

import { locale, t } from "../../i18n";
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
    return { state: "off", title: t("common.off"), detail: t("mesh.thisPhoneIsNotOnThe") };
  }
  if (meshTransports(preference).length === 0) {
    return { state: "off", title: t("common.off"), detail: t("mesh.wiFiAndBluetoothAreBoth") };
  }
  if (status.state === "on") {
    const n = status.nearby;
    return {
      state: "on",
      title: t("common.on"),
      detail: n === 0 ? t("mesh.noOneInReachYet") : t("mesh.devicesInReach", { count: n }),
    };
  }
  if (status.state === "unavailable") {
    return {
      state: "not-ready",
      title: t("mesh.notReady"),
      detail: t("mesh.thisPhoneHasNoValidMesh"),
    };
  }
  if (preference.mode === "offline" && s.online) {
    return { state: "standby", title: t("mesh.standingBy"), detail: t("mesh.youreOnlineTheMeshStartsBy") };
  }
  return { state: "standby", title: t("mesh.starting"), detail: t("mesh.theMeshIsStarting") };
}

export const MESH_MODE_CHOICES: ReadonlyArray<{ id: MeshMode; label: string; detail: string }> = [
  { id: "always", get label() { return t("mesh.wheneverUpIsOpen"); }, get detail() { return t("mesh.withSignalTooSoThisPhone"); } },
  {
    id: "offline",
    get label() { return t("mesh.onlyWithNoConnection"); },
    get detail() { return t("mesh.savesBatteryWhileThisPhoneHas"); },
  },
  { id: "off", get label() { return t("common.off"); }, get detail() { return t("mesh.neverUseTheMesh"); } },
];

export function describePermission(kind: "bluetooth" | "localNetwork", state: MeshPermissionState | null, platform: "ios" | "android"): { text: string; problem: boolean } {
  switch (state) {
    case "granted":
      return { text: t("mesh.allowed"), problem: false };
    case "denied":
      return { text: t("mesh.notAllowedChangeItInThe"), problem: true };
    case "prompt":
      return { text: t("mesh.notAskedYetTheSystemAsks"), problem: false };
    case "unsupported":
      return { text: kind === "bluetooth" ? t("mesh.thisPhoneHasNoBluetoothLe") : t("mesh.notAvailableOnThisPhone"), problem: true };
    case "unknown":
      return {
        text: platform === "ios" ? t("mesh.iosLocalNetwork") : t("mesh.theSystemDoesntSayCheckThe"),
        problem: false,
      };
    default:
      return { text: t("mesh.permissionStateNotAvailable"), problem: false };
  }
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
}

/** Until when the mesh credential is good. */
export function describeCredential(expiresAt: number | null, now: number): { text: string; problem: boolean } {
  if (expiresAt === null) return { text: t("mesh.noneYetConnectToTheInternet"), problem: true };
  if (expiresAt <= now) return { text: t("mesh.expiredRefreshWhileOnline", { when: when(expiresAt) }), problem: true };
  const days = Math.floor((expiresAt - now) / 86_400_000);
  return { text: t("mesh.validUntil", { when: when(expiresAt), days }), problem: false };
}

/** When the offline keys (the pack) were last fetched. */
export function describePack(fetchedAt: number | null): { text: string; problem: boolean } {
  return fetchedAt === null ? { text: t("mesh.neverConnectToTheInternetOnce"), problem: true } : { text: when(fetchedAt), problem: false };
}

export function describeHeld(held: { messages: number; bytes: number }, size: (bytes: number) => string): string {
  if (held.messages === 0 && held.bytes === 0) return t("mesh.holdingNothingForOthersRightNow");
  const n = held.messages;
  return t("mesh.holdingMessagesForOthersTheyStay", { size: size(held.bytes), count: n });
}
