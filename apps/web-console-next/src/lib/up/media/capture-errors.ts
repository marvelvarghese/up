import { t } from "../../i18n";
import type { UpPlatform } from "../platform";

/**
 * What to tell someone when the microphone or the camera could not be used
 * (HD-10): what happened, and where to change it on the device in their
 * hand. `error` is what getUserMedia rejected with.
 */
export function captureProblem(device: "microphone" | "camera", error: unknown, platform: UpPlatform): string {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    const where =
      platform === "ios"
        ? t(device === "microphone" ? "captureErrors.iosMicrophone" : "captureErrors.iosCamera")
        : platform === "android"
          ? t("captureErrors.turnItOnInSettingsApps")
          : t("captureErrors.allowItInTheBrowsersSite");
    return t("captureErrors.upIsntAllowedToUseThe", { device, where });
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return t("captureErrors.thisDeviceHasNoUpCan", { device });
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return t("captureErrors.theIsBeingUsedBySomething", { device });
  }
  return t("captureErrors.upCantUseTheRightNow", { device });
}
