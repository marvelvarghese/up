/**
 * Native push (up-mesh MS-12): a content-free wake-up for the Up app through
 * Apple's push service (APNs) or Google's (FCM), beside Web Push (vapid.ts).
 *
 * What leaves the server is the same on both: a notification that says "Up —
 * New message". No sender, no conversation, no content: the app opens, the
 * device collects its envelopes from its Mailbox and decrypts them itself.
 *
 * Each service is optional and set by the workspace owner as runtime secrets
 * (never committed): APNS_KEY_P8 + APNS_KEY_ID + APNS_TEAM_ID + APNS_TOPIC
 * (+ APNS_ENVIRONMENT, "production" by default), and FCM_SERVICE_ACCOUNT (the
 * service account's JSON). Without them nothing is sent and nothing fails.
 */

import { createSqlExecutor } from "@saas/db/d1";
import { createNativePushRepository, type NativePushRecord } from "@saas/db/messaging";
import { CALL_PUSH_LIMITS, CALL_PUSH_PAYLOAD } from "@saas/contracts/messaging";
import type { Env } from "./env.js";

export type NativePushOutcome = "sent" | "gone" | "failed" | "skipped";

/** The only payload either service ever gets. */
export const WAKE_UP_TEXT = { title: "Up", body: "New message" } as const;

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array | ArrayBuffer) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const jsonB64url = (value: unknown) => b64url(enc.encode(JSON.stringify(value)));

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const raw = atob(body);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isApnsConfigured(env: Env): boolean {
  return Boolean(env.APNS_KEY_P8?.trim() && env.APNS_KEY_ID?.trim() && env.APNS_TEAM_ID?.trim() && env.APNS_TOPIC?.trim());
}

export function isFcmConfigured(env: Env): boolean {
  return Boolean(env.FCM_SERVICE_ACCOUNT?.trim());
}

// ── APNs ──────────────────────────────────────────────────────────────

let apnsToken: { value: string; madeAt: number; key: string } | null = null;

/** The provider token APNs wants: an ES256 JWT, good for up to an hour; remade every 50 minutes. */
export async function apnsProviderToken(env: Env, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const cacheKey = `${env.APNS_KEY_ID}:${env.APNS_TEAM_ID}`;
  if (apnsToken && apnsToken.key === cacheKey && nowSec - apnsToken.madeAt < 50 * 60) return apnsToken.value;
  const key = await crypto.subtle.importKey("pkcs8", pemToDer(env.APNS_KEY_P8!), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signingInput = `${jsonB64url({ alg: "ES256", kid: env.APNS_KEY_ID!.trim() })}.${jsonB64url({ iss: env.APNS_TEAM_ID!.trim(), iat: nowSec })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput));
  const value = `${signingInput}.${b64url(signature)}`;
  apnsToken = { value, madeAt: nowSec, key: cacheKey };
  return value;
}

/**
 * A call push to an iPhone (up-calls CL-4): Apple delivers it through PushKit
 * to the app even when it is not running, and the app must show the system's
 * call screen for it. It says only that a call is ringing: the app learns who
 * is calling from the encrypted offer in its Mailbox. It goes to the device's
 * VoIP token, under the `.voip` topic, and expires with the ring.
 */
export async function sendApnsCall(env: Env, voipToken: string, nowSec = Math.floor(Date.now() / 1000)): Promise<NativePushOutcome> {
  if (!isApnsConfigured(env)) return "skipped";
  try {
    const host = env.APNS_ENVIRONMENT === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
    const response = await (env.PUSH_FETCH ?? fetch)(`https://${host}/3/device/${encodeURIComponent(voipToken)}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${await apnsProviderToken(env)}`,
        "apns-topic": `${env.APNS_TOPIC!.trim()}.voip`,
        "apns-push-type": "voip",
        "apns-priority": "10",
        "apns-expiration": String(nowSec + CALL_PUSH_LIMITS.ttlSeconds),
        "content-type": "application/json",
      },
      body: JSON.stringify(CALL_PUSH_PAYLOAD),
    });
    if (response.status === 410) return "gone";
    if (response.status === 400) {
      const reason = ((await response.json().catch(() => ({}))) as { reason?: string }).reason;
      if (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") return "gone";
    }
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

export async function sendApns(env: Env, deviceToken: string): Promise<NativePushOutcome> {
  if (!isApnsConfigured(env)) return "skipped";
  try {
    const host = env.APNS_ENVIRONMENT === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
    const response = await (env.PUSH_FETCH ?? fetch)(`https://${host}/3/device/${encodeURIComponent(deviceToken)}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${await apnsProviderToken(env)}`,
        "apns-topic": env.APNS_TOPIC!.trim(),
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-collapse-id": "up-new-message",
        "content-type": "application/json",
      },
      body: JSON.stringify({ aps: { alert: WAKE_UP_TEXT, sound: "default" } }),
    });
    if (response.status === 410) return "gone";
    if (response.status === 400) {
      const reason = ((await response.json().catch(() => ({}))) as { reason?: string }).reason;
      if (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") return "gone";
    }
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

// ── FCM ───────────────────────────────────────────────────────────────

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let fcmAccess: { value: string; expiresAt: number; key: string } | null = null;

function serviceAccount(env: Env): ServiceAccount | null {
  try {
    const parsed = JSON.parse(env.FCM_SERVICE_ACCOUNT!) as Partial<ServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return parsed as ServiceAccount;
  } catch {
    return null;
  }
}

/** An OAuth access token for FCM, from the service account (RS256 JWT bearer grant); reused until 5 min before it expires. */
export async function fcmAccessToken(env: Env, account: ServiceAccount, nowSec = Math.floor(Date.now() / 1000)): Promise<string | null> {
  if (fcmAccess && fcmAccess.key === account.client_email && nowSec < fcmAccess.expiresAt - 300) return fcmAccess.value;
  const tokenUri = account.token_uri ?? "https://oauth2.googleapis.com/token";
  const key = await crypto.subtle.importKey("pkcs8", pemToDer(account.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const claims = {
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: tokenUri,
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const signingInput = `${jsonB64url({ alg: "RS256", typ: "JWT" })}.${jsonB64url(claims)}`;
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, key, enc.encode(signingInput));
  const response = await (env.PUSH_FETCH ?? fetch)(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${signingInput}.${b64url(signature)}`,
    }).toString(),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) return null;
  fcmAccess = { value: body.access_token, expiresAt: nowSec + (body.expires_in ?? 3600), key: account.client_email };
  return body.access_token;
}

/**
 * `call`: a call push (up-calls CL-4): a data message with no notification
 * part, delivered at once to the app's own service, which shows the call
 * through the telecom framework. It says only that a call is ringing, and is
 * dropped if it cannot be delivered while the call still rings.
 */
export async function sendFcm(env: Env, deviceToken: string, call = false): Promise<NativePushOutcome> {
  if (!isFcmConfigured(env)) return "skipped";
  const account = serviceAccount(env);
  if (!account) return "failed";
  try {
    const access = await fcmAccessToken(env, account);
    if (!access) return "failed";
    const message = call
      ? { token: deviceToken, data: CALL_PUSH_PAYLOAD, android: { priority: "HIGH", ttl: `${CALL_PUSH_LIMITS.ttlSeconds}s` } }
      : { token: deviceToken, notification: WAKE_UP_TEXT, android: { priority: "HIGH", notification: { tag: "up-new-message" } } };
    const response = await (env.PUSH_FETCH ?? fetch)(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
        body: JSON.stringify({ message }),
      },
    );
    if (response.status === 404) return "gone";
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Best-effort native wake-ups for recipient devices with no open socket,
 * after their envelopes are stored. Drops tokens the services say are gone.
 * `calls`: the devices to ring with a call push instead (up-calls CL-4).
 */
export async function notifyNativeDevices(env: Env, orgId: string, deviceIds: readonly string[], calls: ReadonlySet<string> = new Set()): Promise<void> {
  if ((!isApnsConfigured(env) && !isFcmConfigured(env)) || deviceIds.length === 0 || !env.PLATFORM_DB) return;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createNativePushRepository(executor);
    const listed = await repo.listForDevices(orgId, deviceIds);
    if (!listed.ok) return;
    await Promise.all(
      listed.value.map(async (record: NativePushRecord) => {
        const call = calls.has(record.deviceId);
        // An iPhone that has sent no call token (an older app) gets the ordinary push for a call too.
        const outcome =
          record.platform === "fcm"
            ? await sendFcm(env, record.token, call)
            : call && record.voipToken
              ? await sendApnsCall(env, record.voipToken)
              : await sendApns(env, record.token);
        if (outcome === "gone") await repo.removeByDeviceId(record.deviceId);
      }),
    );
  } catch {
    // Best effort: the envelopes are already safe in the Mailbox.
  } finally {
    await executor.dispose();
  }
}

/** For tests: forget cached provider tokens. */
export function resetNativePushCaches(): void {
  apnsToken = null;
  fcmAccess = null;
}
