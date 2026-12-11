import type { PutPushSubscriptionRequest } from "@saas/contracts/messaging";

/** Convert a base64url VAPID applicationServerKey into an ArrayBuffer for PushManager.subscribe. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob(padded);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone) || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

export function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iP(hone|ad|od)/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS/.test(ua);
}

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

/** Register `/sw.js` once per page session. Never throws. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .catch(() => null);
  }
  return swRegistrationPromise;
}

export function serializePushSubscription(sub: PushSubscription): PutPushSubscriptionRequest | null {
  const json = sub.toJSON();
  const endpoint = json.endpoint ?? sub.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg = await registerServiceWorker();
  if (!reg) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export interface PushApiClient {
  putPushSubscription(orgId: string, deviceId: string, body: PutPushSubscriptionRequest): Promise<unknown>;
  deletePushSubscription(orgId: string, deviceId: string): Promise<unknown>;
}

export async function subscribeDeviceToPush(
  api: PushApiClient,
  orgId: string,
  deviceId: string,
  vapidPublicKey: string,
): Promise<{ ok: true } | { ok: false; reason: "unsupported" | "denied" | "failed" }> {
  if (!isPushSupported()) return { ok: false, reason: "unsupported" };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, reason: "denied" };

  const reg = await registerServiceWorker();
  if (!reg) return { ok: false, reason: "failed" };

  try {
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
    }
    const payload = serializePushSubscription(sub);
    if (!payload) return { ok: false, reason: "failed" };
    await api.putPushSubscription(orgId, deviceId, payload);
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function unsubscribeDeviceFromPush(
  api: PushApiClient,
  orgId: string,
  deviceId: string,
): Promise<void> {
  const existing = await getActivePushSubscription();
  if (existing) {
    await existing.unsubscribe().catch(() => undefined);
  }
  await api.deletePushSubscription(orgId, deviceId).catch(() => undefined);
}
