import type { Env } from "./env.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createBotsRepository, type BotsRepository } from "@saas/db/bots";
import { errorResponse, methodNotAllowed, notFound, successResponse } from "./http.js";
import {
  createBot,
  deleteBot,
  deletePhoto,
  getByUsername,
  getMyBot,
  getPhoto,
  listMyBots,
  putPhoto,
  rotateToken,
  searchBots,
  setCommands,
  updateBot,
  type Actor,
} from "./handlers/registry.js";
import { leaveChat, listChats, pressButton, readMessages, sendMessage, startChat, updateChat } from "./handlers/chats.js";
import { handleBotApi, parseBotApiPath } from "./handlers/bot-api.js";
import { getWebhook, putWebhook } from "./handlers/owner-webhook.js";
import { deleteKey, getAi, playground, putAi, putKey } from "./handlers/ai.js";
import { addMcp, getAccess, listMcp, listTools, putAccess, removeMcp, report, setBlock, updateMcp } from "./handlers/tools-access.js";
import { liftForWorkspace, suspendForWorkspace, workspaceGate, type AuditWriter, type WorkspaceGate } from "./handlers/suspension.js";
import { createEventsRepository } from "@saas/db/events";
import { fetchUserPhones } from "./identity-client.js";
import { deleteMyBotsData } from "./handlers/account.js";
import { chatStub, inboxStub } from "./handlers/chats.js";
import { CHAT_ORIGIN, INBOX_ORIGIN } from "./objects.js";
import type { StreamingClient } from "./ai.js";

const BOTS = "/v1/bots";
const SEARCH = "/v1/bots/search";
const BY_USERNAME_RE = /^\/v1\/bots\/by-username\/([A-Za-z0-9_]{1,32})$/;
const BOT_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})$/;
const TOKEN_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/token$/;
// up-safety SF-2: a workspace's owner suspends a bot one of their members owns.
const SUSPENSION_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/suspension$/;
const COMMANDS_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/commands$/;
const PHOTO_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/photo$/;
const WEBHOOK_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/webhook$/;
const AI_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/ai$/;
const AI_KEY_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/ai\/key$/;
const AI_PLAYGROUND_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/ai\/playground$/;
const MCP_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/mcp$/;
const MCP_ONE_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/mcp\/([0-9a-f-]{36})$/;
const MCP_TOOLS_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/mcp\/([0-9a-f-]{36})\/tools$/;
const ACCESS_RE = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/access$/;
const CHAT_BLOCK_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})\/block$/;
const CHAT_REPORT_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})\/report$/;
const CHATS = "/v1/bots/chats";
const CHAT_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})$/;
const CHAT_START_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})\/start$/;
const CHAT_MESSAGES_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})\/messages$/;
const CHAT_CALLBACK_RE = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})\/callback$/;

/** The edge's word for who is calling; this Worker is reachable only over a service binding. */
function resolveActor(request: Request): Actor | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

export interface RouteDeps {
  repo?: BotsRepository;
  now?: () => Date;
  chats?: DurableObjectNamespace;
  inboxes?: DurableObjectNamespace;
  /** Work after the response (ctx.waitUntil in the Worker). */
  defer?: (work: Promise<unknown>) => void;
  /** Tests: the Anthropic client and the key check. */
  aiClient?: (apiKey: string) => StreamingClient;
  checkKey?: (apiKey: string) => Promise<"ok" | "refused" | "unreachable">;
  /** Tests: a person's verified numbers, and the fetch MCP tool listing uses. */
  phonesOf?: (userId: string) => Promise<string[]>;
  mcpFetch?: typeof fetch;
  /** Tests: the workspace's answers (membership and policy) for the owners' suspension route. */
  workspace?: WorkspaceGate;
  /** Tests: the audit trail's writer. */
  audit?: AuditWriter;
}

/** The two calls erasing makes on a bot's Durable Objects. */
export function objectCalls(chats: DurableObjectNamespace, inboxes: DurableObjectNamespace) {
  return {
    clearChat: async (botId: string, userId: string): Promise<void> => {
      await chatStub(chats, botId, userId).fetch(`${CHAT_ORIGIN}/clear?all=1`, { method: "POST" });
    },
    eraseInbox: async (botId: string): Promise<void> => {
      await inboxStub(inboxes, botId).fetch(`${INBOX_ORIGIN}/erase`, { method: "POST" });
    },
  };
}

export async function route(request: Request, env: Env, deps: RouteDeps = {}): Promise<Response> {
  const url = new URL(request.url);
  const requestId = request.headers.get("x-request-id") ?? `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const { pathname } = url;
  const method = request.method;

  if (pathname === "/health") return successResponse({ status: "ok", service: "bots-worker" }, requestId);

  // The Bot API (BT-4): the token in the path is the credential; no session.
  if (parseBotApiPath(pathname)) {
    const chats = deps.chats ?? env.BOT_CHAT;
    const inboxes = deps.inboxes ?? env.BOT_INBOX;
    if ((!deps.repo && !env.PLATFORM_DB) || !chats || !inboxes) {
      return Response.json({ ok: false, error_code: 503, description: "Service Unavailable" }, { status: 503 });
    }
    const executor = deps.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
    try {
      return await handleBotApi(request, url, {
        repo: deps.repo ?? createBotsRepository(executor!),
        chats,
        inboxes,
        now: deps.now ?? (() => new Date()),
      });
    } finally {
      if (executor) await executor.dispose();
    }
  }

  // Account deletion (BT-8). Internal: the edge calls it from DELETE /v1/auth/account and forwards no other /v1/me path here.
  if (pathname === "/v1/me/bots-data") {
    if (method !== "DELETE") return methodNotAllowed(requestId);
    const actor = resolveActor(request);
    if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
    const chats = deps.chats ?? env.BOT_CHAT;
    const inboxes = deps.inboxes ?? env.BOT_INBOX;
    if (!chats || !inboxes || (!deps.repo && !env.PLATFORM_DB)) return errorResponse("service_unavailable", "Bots unavailable", 503, requestId);
    const executor = deps.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
    try {
      return await deleteMyBotsData(requestId, actor, {
        repo: deps.repo ?? createBotsRepository(executor!),
        now: deps.now ?? (() => new Date()),
        clearChat: async (botId, userId) => {
          await chatStub(chats, botId, userId).fetch(`${CHAT_ORIGIN}/clear?all=1`, { method: "POST" });
        },
        eraseInbox: async (botId) => {
          await inboxStub(inboxes, botId).fetch(`${INBOX_ORIGIN}/erase`, { method: "POST" });
        },
      });
    } finally {
      if (executor) await executor.dispose();
    }
  }

  if (!pathname.startsWith(BOTS)) return notFound(requestId, pathname);

  const actor = resolveActor(request);
  if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  // Bots belong to people; an API key can't own or open one.
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Bots are for signed-in people", 403, requestId);

  if (!deps.repo && !env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const executor = deps.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps.repo ?? createBotsRepository(executor!);
    const d = { repo, now: deps.now ?? (() => new Date()) };
    const ai = {
      secret: env.BOT_SECRETS_KEY,
      ...(deps.aiClient ? { client: deps.aiClient } : {}),
      ...(deps.checkKey ? { checkKey: deps.checkKey } : {}),
    };

    if (pathname === BOTS) {
      if (method === "POST") return await createBot(request, requestId, actor, d);
      if (method === "GET") return await listMyBots(requestId, actor, d);
      return methodNotAllowed(requestId);
    }
    if (pathname === SEARCH) {
      if (method !== "GET") return methodNotAllowed(requestId);
      return await searchBots(url, requestId, d);
    }
    // A person's bot chats (BT-3).
    if (pathname === CHATS || pathname.startsWith(`${CHATS}/`)) {
      const chats = deps.chats ?? env.BOT_CHAT;
      const inboxes = deps.inboxes ?? env.BOT_INBOX;
      if (!chats || !inboxes) return errorResponse("internal_error", "Bot chats unavailable", 503, requestId);
      const phonesOf =
        deps.phonesOf ?? ((userId: string) => fetchUserPhones(env.IDENTITY_WORKER, userId, requestId));
      const c = { ...d, chats, inboxes, ai, phonesOf, ...(deps.defer ? { defer: deps.defer } : {}) };
      const t = { ...d, secret: env.BOT_SECRETS_KEY };
      if (pathname === CHATS) return method === "GET" ? await listChats(requestId, actor, c) : methodNotAllowed(requestId);
      let cm: RegExpExecArray | null;
      if ((cm = CHAT_START_RE.exec(pathname))) {
        return method === "POST" ? await startChat(request, requestId, actor, cm[1]!, c) : methodNotAllowed(requestId);
      }
      if ((cm = CHAT_MESSAGES_RE.exec(pathname))) {
        if (method === "GET") return await readMessages(url, requestId, actor, cm[1]!, c);
        if (method === "POST") return await sendMessage(request, requestId, actor, cm[1]!, c);
        return methodNotAllowed(requestId);
      }
      if ((cm = CHAT_CALLBACK_RE.exec(pathname))) {
        return method === "POST" ? await pressButton(request, requestId, actor, cm[1]!, c) : methodNotAllowed(requestId);
      }
      if ((cm = CHAT_BLOCK_RE.exec(pathname))) {
        if (method === "POST") return await setBlock(requestId, actor, cm[1]!, true, t);
        if (method === "DELETE") return await setBlock(requestId, actor, cm[1]!, false, t);
        return methodNotAllowed(requestId);
      }
      if ((cm = CHAT_REPORT_RE.exec(pathname))) {
        return method === "POST" ? await report(request, requestId, actor, cm[1]!, t) : methodNotAllowed(requestId);
      }
      if ((cm = CHAT_RE.exec(pathname))) {
        if (method === "PATCH") return await updateChat(request, requestId, actor, cm[1]!, c);
        return method === "DELETE" ? await leaveChat(requestId, actor, cm[1]!, c) : methodNotAllowed(requestId);
      }
      return notFound(requestId, pathname);
    }

    let m = BY_USERNAME_RE.exec(pathname);
    if (m) {
      if (method !== "GET") return methodNotAllowed(requestId);
      return await getByUsername(requestId, m[1]!, d);
    }
    if ((m = BOT_RE.exec(pathname))) {
      if (method === "GET") return await getMyBot(requestId, actor, m[1]!, d);
      if (method === "PATCH") return await updateBot(request, requestId, actor, m[1]!, d);
      if (method === "DELETE") {
        const chats = deps.chats ?? env.BOT_CHAT;
        const inboxes = deps.inboxes ?? env.BOT_INBOX;
        return await deleteBot(requestId, actor, m[1]!, { ...d, objects: chats && inboxes ? objectCalls(chats, inboxes) : null });
      }
      return methodNotAllowed(requestId);
    }
    if ((m = TOKEN_RE.exec(pathname))) {
      if (method !== "POST") return methodNotAllowed(requestId);
      return await rotateToken(requestId, actor, m[1]!, d);
    }
    if ((m = SUSPENSION_RE.exec(pathname))) {
      if (method !== "POST" && method !== "DELETE") return methodNotAllowed(requestId);
      const workspace = deps.workspace ?? workspaceGate(env.MEMBERSHIP_WORKER, env.POLICY_WORKER, requestId);
      // The workspace's audit trail (events context): who suspended or reinstated which bot.
      const audit: AuditWriter | null =
        deps.audit ??
        (executor
          ? async (entry) => {
              const hex = () => crypto.randomUUID().replace(/-/g, "");
              const written = await createEventsRepository(executor).appendEventWithAudit({
                event: {
                  id: hex(),
                  type: entry.type,
                  version: 1,
                  source: "bots-worker",
                  occurredAt: entry.at,
                  actorType: "user",
                  actorId: entry.actorId,
                  orgId: entry.orgId,
                  subjectKind: "bot",
                  subjectId: entry.botId,
                  subjectName: `@${entry.botUsername}`,
                  requestId: entry.requestId,
                  payload: { botId: entry.botId, username: entry.botUsername },
                },
                audit: {
                  id: hex(),
                  category: "safety",
                  description:
                    entry.type === "bot.suspended"
                      ? `Bot @${entry.botUsername} suspended by a workspace owner`
                      : `Suspension of bot @${entry.botUsername} lifted by a workspace owner`,
                },
              });
              return written.ok;
            }
          : null);
      const s = { ...d, workspace, audit };
      return method === "POST"
        ? await suspendForWorkspace(request, requestId, actor, m[1]!, s)
        : await liftForWorkspace(url, requestId, actor, m[1]!, s);
    }
    if ((m = COMMANDS_RE.exec(pathname))) {
      if (method !== "PUT") return methodNotAllowed(requestId);
      return await setCommands(request, requestId, actor, m[1]!, d);
    }
    const tools = { ...d, secret: env.BOT_SECRETS_KEY, ...(deps.mcpFetch ? { mcpFetch: deps.mcpFetch } : {}) };
    if ((m = MCP_RE.exec(pathname))) {
      if (method === "GET") return await listMcp(requestId, actor, m[1]!, tools);
      if (method === "POST") return await addMcp(request, requestId, actor, m[1]!, tools);
      return methodNotAllowed(requestId);
    }
    if ((m = MCP_TOOLS_RE.exec(pathname))) {
      return method === "POST" ? await listTools(requestId, actor, m[1]!, m[2]!, tools) : methodNotAllowed(requestId);
    }
    if ((m = MCP_ONE_RE.exec(pathname))) {
      if (method === "PATCH") return await updateMcp(request, requestId, actor, m[1]!, m[2]!, tools);
      if (method === "DELETE") return await removeMcp(requestId, actor, m[1]!, m[2]!, tools);
      return methodNotAllowed(requestId);
    }
    if ((m = ACCESS_RE.exec(pathname))) {
      if (method === "GET") return await getAccess(requestId, actor, m[1]!, tools);
      if (method === "PUT") return await putAccess(request, requestId, actor, m[1]!, tools);
      return methodNotAllowed(requestId);
    }
    if ((m = AI_RE.exec(pathname))) {
      if (method === "GET") return await getAi(requestId, actor, m[1]!, { ...d, ...ai });
      if (method === "PUT") return await putAi(request, requestId, actor, m[1]!, { ...d, ...ai });
      return methodNotAllowed(requestId);
    }
    if ((m = AI_KEY_RE.exec(pathname))) {
      if (method === "PUT") return await putKey(request, requestId, actor, m[1]!, { ...d, ...ai });
      if (method === "DELETE") return await deleteKey(requestId, actor, m[1]!, { ...d, ...ai });
      return methodNotAllowed(requestId);
    }
    if ((m = AI_PLAYGROUND_RE.exec(pathname))) {
      if (method === "POST") return await playground(request, requestId, actor, m[1]!, { ...d, ...ai });
      return methodNotAllowed(requestId);
    }
    if ((m = WEBHOOK_RE.exec(pathname))) {
      const inboxes = deps.inboxes ?? env.BOT_INBOX;
      if (!inboxes) return errorResponse("internal_error", "Bot inboxes unavailable", 503, requestId);
      if (method === "GET") return await getWebhook(requestId, actor, m[1]!, { repo, inboxes });
      if (method === "PUT") return await putWebhook(request, requestId, actor, m[1]!, { repo, inboxes });
      return methodNotAllowed(requestId);
    }
    if ((m = PHOTO_RE.exec(pathname))) {
      if (method === "GET") return await getPhoto(request, requestId, m[1]!, d);
      if (method === "PUT") return await putPhoto(request, requestId, actor, m[1]!, d);
      if (method === "DELETE") return await deletePhoto(requestId, actor, m[1]!, d);
      return methodNotAllowed(requestId);
    }
    return notFound(requestId, pathname);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
