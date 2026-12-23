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
        ? `Turn it on in Settings › Up › ${device === "microphone" ? "Microphone" : "Camera"}.`
        : platform === "android"
          ? "Turn it on in Settings › Apps › Up › Permissions."
          : "Allow it in the browser's site settings, then try again.";
    return `Up isn't allowed to use the ${device}. ${where}`;
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return `This device has no ${device} Up can use.`;
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return `The ${device} is being used by something else. Close it there and try again.`;
  }
  return `Up can't use the ${device} right now.`;
}
