/**
 * Which shell the messenger is running in (up-mesh MS-3): the web, or the
 * native app on iOS or Android. The Capacitor shell puts `window.Capacitor`
 * on the page before any script runs, so this needs no dependency on it.
 */
import { t } from "../i18n";

export type UpPlatform = "web" | "ios" | "android";

interface CapacitorGlobal {
  getPlatform?: () => string;
  isNativePlatform?: () => boolean;
}

export function upPlatform(scope: { Capacitor?: CapacitorGlobal } | undefined = globalThis as never): UpPlatform {
  const capacitor = scope?.Capacitor;
  if (!capacitor?.isNativePlatform?.()) return "web";
  const platform = capacitor.getPlatform?.();
  return platform === "ios" || platform === "android" ? platform : "web";
}

export function platformLabel(platform: UpPlatform): string {
  switch (platform) {
    case "ios":
      return t("platform.upForIos");
    case "android":
      return t("platform.upForAndroid");
    default:
      return t("platform.upForTheWeb");
  }
}

/**
 * Which platform's navigation a phone gets (UP-23): Apple's floating tab bar
 * or Material's navigation bar. The native app says which it is; in a
 * browser the user agent does, and anything not Apple's gets Material.
 */
export type NavStyle = "ios" | "android";

export function navStyle(platform: UpPlatform, userAgent: string): NavStyle {
  if (platform !== "web") return platform;
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent) ? "ios" : "android";
}
