import { CALL_PUSH_LIMITS, CALL_PUSH_PAYLOAD, PUSH_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createPushSubscriptionRepository } from "@saas/db/messaging";
import type { Env } from "./env.js";
import { encryptWebPushPayload } from "./web-push-payload.js";

const DEFAULT_VAPID_SUBJECT = "mailto:push@up.sourceplane.io";
const VAPID_TOKEN_TTL_SECONDS = 43_200; // 12 hours

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonBase64Url(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

export function isPushConfigured(env: Env): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

/**
 * Builds an RFC 8292 VAPID `Authorization` header using Web Crypto ES256.
 * Accepts standard `web-push generate-vapid-keys` base64url keys (65-byte
 * uncompressed P-256 public key and 32-byte raw P-256 private scalar).
 */
export async function buildVapidAuthorizationHeader(
  endpoint: string,
  publicKeyB64Url: string,
  privateKeyB64Url: string,
  subject: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const pubBytes = base64UrlToBytes(publicKeyB64Url.trim());
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error("VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 key");
  }
  const x = bytesToBase64Url(pubBytes.subarray(1, 33));
  const y = bytesToBase64Url(pubBytes.subarray(33, 65));
  const d = privateKeyB64Url.trim();

  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d, ext: false },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );

  const aud = new URL(endpoint).origin;
  const header = jsonBase64Url({ typ: "JWT", alg: "ES256" });
  const payload = jsonBase64Url({
    aud,
    exp: nowSec + VAPID_TOKEN_TTL_SECONDS,
    sub: subject.trim() || DEFAULT_VAPID_SUBJECT,
  });
  const signingInput = `${header}.${payload}`;
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  const sig = bytesToBase64Url(new Uint8Array(sigBuf));
  return `vapid t=${signingInput}.${sig}, k=${publicKeyB64Url.trim()}`;
}

/**
 * The Web Push services browsers use (HD-9). A subscription's endpoint is
 * given to this server by a member's browser and this server then makes
 * requests to it, so it is accepted, and used, only if it is one of theirs:
 *
 *   fcm.googleapis.com                  Chrome, Edge on Android, Brave, Opera, Samsung Internet
 *   *.push.services.mozilla.com         Firefox
 *   *.notify.windows.com                Edge on Windows
 *   web.push.apple.com, *.push.apple.com  Safari
 *
 * https on the default port, with no credentials in the URL.
 */
const PUSH_SERVICE_HOSTS: readonly string[] = ["fcm.googleapis.com", "web.push.apple.com"];
const PUSH_SERVICE_SUFFIXES: readonly string[] = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

export function isPushServiceEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.includes(host) || PUSH_SERVICE_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export type PushSendOutcome = "sent" | "gone" | "failed";

/**
 * Sends a content-free Web Push wake-up (RFC 8030 + RFC 8292).
 * The HTTP body is strictly empty (0 bytes): no sender, conversation id,
 * or message content ever leaves the server.
 */
export async function sendWakeUpPush(env: Env, endpoint: string): Promise<PushSendOutcome> {
  if (!isPushConfigured(env)) return "failed";
  // An endpoint stored before the allow-list that is not a push service's:
  // nothing is sent to it, and "gone" has the caller drop the subscription.
  if (!isPushServiceEndpoint(endpoint)) return "gone";
  try {
    const authHeader = await buildVapidAuthorizationHeader(
      endpoint,
      env.VAPID_PUBLIC_KEY!,
      env.VAPID_PRIVATE_KEY!,
      env.VAPID_SUBJECT ?? DEFAULT_VAPID_SUBJECT,
    );
    const fetcher = env.PUSH_FETCH ?? fetch;
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        TTL: String(PUSH_LIMITS.ttlSeconds),
        Urgency: "high",
        "Content-Length": "0",
      },
    });
    if (response.status === 404 || response.status === 410) return "gone";
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * A call push to a browser (up-calls CL-4): the one Web Push with a body. The
 * body says only `{"up":"call"}`, sealed to the browser's own subscription
 * keys (./web-push-payload.ts), so the service worker can tell a call from a
 * message and show "Incoming call" with Accept and Decline. It expires with
 * the ring, and a newer one replaces an undelivered older one.
 */
export async function sendCallPush(env: Env, subscription: { endpoint: string; p256dh: string; auth: string }): Promise<PushSendOutcome> {
  if (!isPushConfigured(env)) return "failed";
  try {
    const body = await encryptWebPushPayload(new TextEncoder().encode(JSON.stringify(CALL_PUSH_PAYLOAD)), subscription);
    const response = await (env.PUSH_FETCH ?? fetch)(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: await buildVapidAuthorizationHeader(
          subscription.endpoint,
          env.VAPID_PUBLIC_KEY!,
          env.VAPID_PRIVATE_KEY!,
          env.VAPID_SUBJECT ?? DEFAULT_VAPID_SUBJECT,
        ),
        TTL: String(CALL_PUSH_LIMITS.ttlSeconds),
        Urgency: "high",
        Topic: "up-call",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
      },
      body,
    });
    if (response.status === 404 || response.status === 410) return "gone";
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Best-effort wake-up pushes for offline recipient devices after envelopes are
 * stored in their Mailboxes. Prunes expired (404/410) subscriptions.
 * `calls`: the devices to ring with a call push instead (up-calls CL-4).
 */
export async function notifyOfflineDevices(env: Env, orgId: string, offlineDeviceIds: readonly string[], calls: ReadonlySet<string> = new Set()): Promise<void> {
  if (!isPushConfigured(env) || offlineDeviceIds.length === 0 || !env.PLATFORM_DB) return;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createPushSubscriptionRepository(executor);
    const listed = await repo.listSubscriptionsForDevices(orgId, offlineDeviceIds);
    if (!listed.ok || listed.value.length === 0) return;

    await Promise.all(
      listed.value.map(async (sub) => {
        const outcome = calls.has(sub.deviceId) ? await sendCallPush(env, sub) : await sendWakeUpPush(env, sub.endpoint);
        if (outcome === "gone") {
          await repo.deleteByDeviceId(sub.deviceId);
        }
      }),
    );
  } catch {
    // Best-effort wake-up: envelopes are already safely stored in the Mailbox.
  } finally {
    await executor.dispose();
  }
}
