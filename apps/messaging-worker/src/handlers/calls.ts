import type { CallIceServer, CallRelayCredentialsResponse, CallRelayState } from "@saas/contracts/messaging";
import { CALL_LIMITS } from "@saas/contracts/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { successResponse } from "../http.js";
import { bindingsMissing, unavailable } from "./shared.js";

/**
 * Where a device learns its own public address when there is no relay: the
 * same provider that already serves Up, so no further party learns that a
 * member is placing a call. STUN carries no credential and relays nothing.
 */
export const PUBLIC_STUN: CallIceServer = { urls: ["stun:stun.cloudflare.com:3478"] };

const ICE_URL_RE = /^(stun|turn|turns):[A-Za-z0-9.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/;

/** Both halves of the TURN key are set (the id alone, or the secret alone, is "not configured"). */
export function isRelayConfigured(env: Env): boolean {
  return Boolean(env.TURN_KEY_ID?.trim() && env.TURN_KEY_API_TOKEN?.trim());
}

/**
 * Keep only what an `RTCPeerConnection` needs from the relay's answer, and
 * only if it is shaped as expected: a list of servers with stun:/turn:/turns:
 * URLs and, for TURN, a username and a credential. Anything else is dropped,
 * so a changed or wrong answer cannot put an arbitrary string in a client.
 */
export function readIceServers(raw: unknown): CallIceServer[] {
  const list = raw && typeof raw === "object" ? (raw as { iceServers?: unknown }).iceServers : null;
  if (!Array.isArray(list)) return [];
  const servers: CallIceServer[] = [];
  for (const entry of list.slice(0, CALL_LIMITS.maxIceServers)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const urls = (Array.isArray(e.urls) ? e.urls : [e.urls])
      .filter((url): url is string => typeof url === "string" && url.length <= CALL_LIMITS.maxIceUrlLength && ICE_URL_RE.test(url))
      .slice(0, CALL_LIMITS.maxIceUrlsPerServer);
    if (urls.length === 0) continue;
    const relays = urls.some((url) => !url.startsWith("stun:"));
    if (!relays) {
      servers.push({ urls });
      continue;
    }
    const { username, credential } = e;
    if (typeof username !== "string" || typeof credential !== "string") continue;
    if (!username || !credential) continue;
    if (username.length > CALL_LIMITS.maxIceCredentialLength || credential.length > CALL_LIMITS.maxIceCredentialLength) continue;
    servers.push({ urls, username, credential });
  }
  return servers;
}

/** How long the relay's API has to answer. Exported for the test, which does not wait this long. */
export const RELAY_REQUEST_TIMEOUT_MS = 4_000;

async function mintRelayCredentials(env: Env): Promise<CallIceServer[] | null> {
  const keyId = env.TURN_KEY_ID!.trim();
  try {
    const response = await (env.TURN_FETCH ?? fetch)(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN!.trim()}`, "content-type": "application/json" },
        // No `customIdentifier`: the relay's analytics are not told which member or workspace a credential is for.
        body: JSON.stringify({ ttl: CALL_LIMITS.relayCredentialTtlSeconds }),
        // A relay API that hangs must not hold a call's set-up: past this the answer is `unavailable`.
        signal: AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const servers = readIceServers(await response.json());
    return servers.some((server) => server.credential) ? servers : null;
  } catch {
    return null;
  }
}

/**
 * POST /v1/organizations/{org}/calls/relay-credentials
 *
 * What a device needs to connect a call's media (up-calls design §5): where
 * to learn its public address (STUN) and, when the owner has set a TURN key
 * (`TURN_KEY_ID` and `TURN_KEY_API_TOKEN`), short-lived credentials for the
 * relay. Without the key the answer is still 200 and says `not_configured`:
 * "no relay" is a state the app explains, not an error.
 *
 * Any active member of the workspace may ask. Nothing is stored and nothing
 * is written to the audit trail or a log: the request names no conversation,
 * no callee and no call. The TURN key never leaves this Worker, and the
 * answer is never kept by the edge's idempotency store.
 */
export async function handleCallRelayCredentials(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const now = Date.now();
  let relay: CallRelayState = "not_configured";
  let iceServers: CallIceServer[] = [PUBLIC_STUN];
  let expiresAt: string | null = null;
  if (isRelayConfigured(env)) {
    const minted = await mintRelayCredentials(env);
    if (minted) {
      relay = "ok";
      iceServers = minted;
      expiresAt = new Date(now + CALL_LIMITS.relayCredentialTtlSeconds * 1000).toISOString();
    } else {
      relay = "unavailable";
    }
  }
  const body: CallRelayCredentialsResponse = { relay, iceServers, expiresAt, serverTime: new Date(now).toISOString() };
  const response = successResponse(body, requestId);
  response.headers.set("cache-control", "no-store");
  return response;
}
