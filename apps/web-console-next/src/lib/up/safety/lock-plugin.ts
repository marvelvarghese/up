/**
 * The native lock plugin's interface (`UpLock`, up-safety SF-3): the iOS and
 * Android apps ask the system to confirm it is the phone's owner. Up never
 * sees a face, a fingerprint or the device's passcode: only yes or no.
 *
 * iOS: LocalAuthentication, `.deviceOwnerAuthentication` (Face ID or Touch ID,
 * falling back to the device passcode). Android: the system's biometric
 * prompt allowing the device credential.
 */

export interface LockAvailability {
  /** The device has a screen lock the prompt can use. False: app lock cannot be turned on. */
  available: boolean;
  /** What the prompt will offer first, for the wording on screen. */
  kind: "face" | "fingerprint" | "biometric" | "passcode" | "none";
}

export interface UpLockPlugin {
  available(): Promise<LockAvailability>;
  /** Shows the system's prompt. `ok: false` covers a wrong try, a cancel and a prompt that could not be shown. */
  authenticate(options: { reason: string }): Promise<{ ok: boolean }>;
  /**
   * Screen security (up-safety SF-4): Android keeps Up out of screenshots,
   * recordings and the recents screen (FLAG_SECURE); iOS covers Up in the app
   * switcher. The native side keeps the choice (on unless turned off) and
   * applies it at launch; the page only reads and changes it.
   */
  getScreenSecurity(): Promise<{ on: boolean }>;
  setScreenSecurity(options: { on: boolean }): Promise<{ on: boolean }>;
}

/** The plugin in the native app; null on the web, which uses a passcode. */
export async function nativeLockPlugin(): Promise<UpLockPlugin | null> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform()) return null;
  const plugin = registerPlugin<UpLockPlugin>("UpLock");
  // A plain object: Capacitor's own is a Proxy that answers `then`, so awaiting it never settles (see mesh/plugin.ts).
  return {
    available: async () => {
      try {
        const answer = await plugin.available();
        return { available: answer.available === true, kind: answer.kind ?? "biometric" };
      } catch {
        return { available: false, kind: "none" };
      }
    },
    authenticate: async (options) => {
      try {
        return { ok: (await plugin.authenticate(options)).ok === true };
      } catch {
        // A prompt that could not be shown is not a yes.
        return { ok: false };
      }
    },
    // Not being able to ask reads as on: that is the default, and the safe side to show.
    getScreenSecurity: async () => {
      try {
        return { on: (await plugin.getScreenSecurity()).on !== false };
      } catch {
        return { on: true };
      }
    },
    setScreenSecurity: async (options) => ({ on: (await plugin.setScreenSecurity(options)).on === true }),
  };
}

/** What screen security does on this platform, in one sentence for the settings page. */
export function screenSecurityDescription(platform: "ios" | "android"): string {
  return platform === "android"
    ? "Keeps Up out of screenshots and screen recordings, and shows a blank card for it in the recent apps screen."
    : "Covers Up in the app switcher, so its picture there shows no chat. An iPhone does not let an app stop screenshots.";
}

export function lockKindLabel(kind: LockAvailability["kind"]): string {
  switch (kind) {
    case "face":
      return "Face ID";
    case "fingerprint":
      return "your fingerprint";
    case "passcode":
      return "this phone's passcode";
    default:
      return "your face, fingerprint or this phone's passcode";
  }
}
