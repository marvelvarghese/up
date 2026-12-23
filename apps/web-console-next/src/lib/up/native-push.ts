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
  register(token: { platform: "apns" | "fcm"; token: string; voipToken?: string }): Promise<unknown>;
  /**
   * up-calls CL-4, iPhone only: the PushKit token call pushes go to. It is
   * sent with the notification token, and sent again when it arrives later.
   */
  voip?: {
    token(): Promise<string | null>;
    onToken(listener: () => void): Promise<() => void>;
  };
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
  let last: string | null = null;
  const send = async (): Promise<void> => {
    if (!last) return;
    const voipToken = kind === "apns" ? await deps.voip?.token().catch(() => null) : null;
    await deps.register({ platform: kind, token: last, ...(voipToken ? { voipToken } : {}) }).catch(() => undefined);
  };
  try {
    let permission = (await plugin.checkPermissions()).receive;
    if (permission === "prompt" || permission === "prompt-with-rationale") permission = (await plugin.requestPermissions()).receive;
    if (permission !== "granted") return () => {};
    handles.push(
      await plugin.addListener("registration", (token) => {
        if (!token?.value) return;
        last = token.value;
        void send();
      }),
      await plugin.addListener("registrationError", () => undefined),
    );
    if (kind === "apns" && deps.voip) {
      const off = await deps.voip.onToken(() => void send());
      handles.push({ remove: async () => off() });
    }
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
