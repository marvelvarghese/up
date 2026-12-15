/**
 * Native push in the app (up-mesh MS-12): ask once for permission to show
 * notifications, take the push token APNs or FCM gives this phone, and hand it
 * to the server for this device. The server's push says only "New message";
 * the app opens and collects its envelopes itself.
 *
 * On the web this does nothing (the browser has Web Push). On Android without
 * a Firebase project (no google-services.json in the build) registration
 * fails, and this gives up quietly: the app still works, it just is not woken.
 */

export interface NativePushDeps {
  register(token: { platform: "apns" | "fcm"; token: string }): Promise<unknown>;
}

interface PushPlugin {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  addListener(event: "registration", cb: (token: { value: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "registrationError", cb: (error: unknown) => void): Promise<{ remove(): Promise<void> }>;
}

/** Starts native push once; resolves to a stop function. */
export async function startNativePush(deps: NativePushDeps, load: () => Promise<{ plugin: PushPlugin; platform: string } | null> = loadPlugin): Promise<() => void> {
  const loaded = await load();
  if (!loaded) return () => {};
  const { plugin, platform } = loaded;
  const kind = platform === "ios" ? "apns" : platform === "android" ? "fcm" : null;
  if (!kind) return () => {};
  const handles: Array<{ remove(): Promise<void> }> = [];
  try {
    let permission = (await plugin.checkPermissions()).receive;
    if (permission === "prompt" || permission === "prompt-with-rationale") permission = (await plugin.requestPermissions()).receive;
    if (permission !== "granted") return () => {};
    handles.push(
      await plugin.addListener("registration", (token) => {
        if (token?.value) void deps.register({ platform: kind, token: token.value }).catch(() => undefined);
      }),
      await plugin.addListener("registrationError", () => undefined),
    );
    await plugin.register();
  } catch {
    // No push on this build (no Firebase project, no entitlement): the app works without it.
  }
  return () => {
    for (const h of handles) void h.remove().catch(() => undefined);
  };
}

async function loadPlugin(): Promise<{ plugin: PushPlugin; platform: string } | null> {
  const { Capacitor } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform()) return null;
  const { PushNotifications } = await import("@capacitor/push-notifications");
  return { plugin: PushNotifications as unknown as PushPlugin, platform: Capacitor.getPlatform() };
}
