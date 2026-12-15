/**
 * Which shell the messenger is running in (up-mesh MS-3): the web, or the
 * native app on iOS or Android. The Capacitor shell puts `window.Capacitor`
 * on the page before any script runs, so this needs no dependency on it.
 */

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
      return "Up for iOS";
    case "android":
      return "Up for Android";
    default:
      return "Up for the web";
  }
}
