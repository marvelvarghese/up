import type { Env } from "./env";
import { errorResponse } from "./http";
import { bearerToken, cacheApiStore } from "./actor-cache";
import { enforceRateLimit } from "./rate-limit";
import { resolveActor } from "./resolve-actor";

/**
 * DELETE /v1/auth/account — delete the signed-in person's account and
 * everything the server holds about them (up-launch LN-4).
 *
 * Body: `{ "confirmEmail": "<the account's email>" }`. Typing it is the
 * confirmation; a mismatch changes nothing (400 confirmation_mismatch).
 *
 * The workers own their data, so the edge runs five steps, in this order:
 *
 *   1. membership-worker  DELETE /v1/me/memberships?dry_run=1
 *      Nothing is deleted anywhere while the person is the last owner of a
 *      workspace that still has members (422 last_owner, naming them).
 *   2. messaging-worker   DELETE /v1/me/messaging-data
 *      Every device's Mailbox is revoked (waiting envelopes deleted), then
 *      devices, keys, push subscriptions, link requests, Status and
 *      conversation memberships.
 *   3. bots-worker        DELETE /v1/me/bots-data (up-bots BT-8)
 *      Their bot chats; the bots they own, with every chat and update of
 *      them; their blocks and reports on other people's bots.
 *   4. membership-worker  DELETE /v1/me/memberships
 *      Memberships, roles, invitations addressed to them; workspaces where
 *      they were the only member.
 *   5. identity-worker    DELETE /v1/auth/account
 *      Sessions, sign-in codes and history, profile photo, the account.
 *
 * Every step is idempotent and each later step only runs once the one before
 * it succeeded, so a failure part-way (503) is fixed by asking again: the
 * account still exists and the person is still signed in until step 5.
 */

export const ACCOUNT_PATH = "/v1/auth/account";

export function isAccountRoute(pathname: string): boolean {
  return pathname === ACCOUNT_PATH;
}

const MAX_BODY_BYTES = 1024;

export async function handleAccountRoute(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== "DELETE") return errorResponse("unsupported", "Method not allowed", 405, requestId);

  const gate = await enforceRateLimit(request, requestId, env, "auth");
  if (gate.kind === "denied") return gate.response;

  const actor = await resolveActor(request, env, requestId);
  if ("error" in actor) return actor.error;
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can delete their account", 403, requestId);

  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return errorResponse("bad_request", "Request body too large", 413, requestId);
  let confirmEmail: unknown;
  try {
    confirmEmail = (JSON.parse(text) as { confirmEmail?: unknown }).confirmEmail;
  } catch {
    confirmEmail = undefined;
  }
  if (
    typeof confirmEmail !== "string" ||
    !actor.email ||
    confirmEmail.trim().toLowerCase() !== actor.email.trim().toLowerCase()
  ) {
    return errorResponse("confirmation_mismatch", "Type your account's email address to confirm.", 400, requestId);
  }

  if (!env.MEMBERSHIP_WORKER || !env.MESSAGING_WORKER || !env.BOTS_WORKER || !env.IDENTITY_WORKER) {
    return errorResponse("internal_error", "Account deletion is unavailable", 503, requestId);
  }

  const asActor = (): Headers => {
    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", actor.subjectId);
    headers.set("x-actor-subject-type", actor.subjectType);
    headers.set("x-actor-email", actor.email);
    return headers;
  };
  const call = async (binding: Fetcher, url: string, headers: Headers): Promise<Response | null> => {
    try {
      return await binding.fetch(url, { method: "DELETE", headers });
    } catch {
      return null;
    }
  };
  const unavailable = () =>
    errorResponse("internal_error", "Your account could not be deleted just now. Nothing more was deleted; try again.", 503, requestId);
  const passOn = async (response: Response): Promise<Response> =>
    new Response(await response.text(), { status: response.status, headers: { "content-type": "application/json" } });

  // 1. Can the account go?
  const check = await call(env.MEMBERSHIP_WORKER, "https://membership.internal/v1/me/memberships?dry_run=1", asActor());
  if (!check) return unavailable();
  if (check.status === 422) return passOn(check);
  if (!check.ok) return unavailable();

  // 2. Messaging data, Mailboxes first.
  const messaging = await call(env.MESSAGING_WORKER, "https://messaging.internal/v1/me/messaging-data", asActor());
  if (!messaging?.ok) return unavailable();

  // 3. Bots: the ones they own, and their chats with everyone else's.
  const bots = await call(env.BOTS_WORKER, "https://bots.internal/v1/me/bots-data", asActor());
  if (!bots?.ok) return unavailable();

  // 4. Memberships.
  const memberships = await call(env.MEMBERSHIP_WORKER, "https://membership.internal/v1/me/memberships", asActor());
  if (!memberships) return unavailable();
  if (memberships.status === 422) return passOn(memberships);
  if (!memberships.ok) return unavailable();

  // 5. The account. It resolves the bearer itself.
  const identityHeaders = new Headers();
  identityHeaders.set("x-request-id", requestId);
  identityHeaders.set("authorization", request.headers.get("authorization") ?? "");
  const account = await call(env.IDENTITY_WORKER, "https://identity.internal/v1/auth/account", identityHeaders);
  if (!account?.ok) return unavailable();

  const token = bearerToken(request.headers.get("authorization"));
  if (token) await cacheApiStore().evict(token);

  return new Response(null, { status: 204, headers: { "x-request-id": requestId } });
}
