// A bot's webhook, set by its owner in Bot Studio (up-bots BT-5), the same
// setting the Bot API's setWebhook makes with the token.
//
//   GET /v1/bots/{id}/webhook   { url, pending, lastError, lastErrorAt, hasSecret }
//   PUT /v1/bots/{id}/webhook   { url | null, secretToken?, dropPending? }
//
// The secret is never read back.

import type { BotsRepository } from "@saas/db/bots";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { parseBotPublicId } from "../ids.js";
import { INBOX_ORIGIN } from "../objects.js";
import { webhookProblem } from "./bot-api.js";
import { inboxStub } from "./chats.js";
import type { Actor } from "./registry.js";

export interface WebhookDeps {
  repo: BotsRepository;
  inboxes: DurableObjectNamespace;
}

async function ownBotUuid(deps: WebhookDeps, idParam: string, actor: Actor): Promise<string | null> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return null;
  const found = await deps.repo.getBot(uuid);
  return found.ok && found.value.ownerUserId === actor.subjectId ? uuid : null;
}

export async function getWebhook(requestId: string, actor: Actor, idParam: string, deps: WebhookDeps): Promise<Response> {
  const uuid = await ownBotUuid(deps, idParam, actor);
  if (!uuid) return errorResponse("not_found", "Bot not found", 404, requestId);
  const r = await inboxStub(deps.inboxes, uuid).fetch(`${INBOX_ORIGIN}/webhook`);
  const { webhook, pending } = (await r.json()) as {
    webhook: { url: string; secret: string | null; lastErrorAt: number | null; lastError: string | null } | null;
    pending: number;
  };
  return successResponse(
    {
      url: webhook?.url ?? null,
      hasSecret: Boolean(webhook?.secret),
      pending,
      lastError: webhook?.lastError ?? null,
      lastErrorAt: webhook?.lastErrorAt ? new Date(webhook.lastErrorAt).toISOString() : null,
    },
    requestId,
  );
}

export async function putWebhook(request: Request, requestId: string, actor: Actor, idParam: string, deps: WebhookDeps): Promise<Response> {
  const uuid = await ownBotUuid(deps, idParam, actor);
  if (!uuid) return errorResponse("not_found", "Bot not found", 404, requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : null;
  const secret = typeof body.secretToken === "string" && body.secretToken ? body.secretToken : null;
  if (url) {
    const problem = webhookProblem(url);
    if (problem) return validationError(requestId, { url: [problem.replace(/^bad webhook: /, "")] });
  }
  if (secret !== null && !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    return validationError(requestId, { secretToken: ["Letters, digits, _ and -, up to 256"] });
  }
  await inboxStub(deps.inboxes, uuid).fetch(`${INBOX_ORIGIN}/webhook`, {
    method: "PUT",
    body: JSON.stringify({ url, secret, dropPending: body.dropPending === true }),
  });
  return getWebhook(requestId, actor, idParam, deps);
}
