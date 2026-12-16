// Tools and limits (up-bots BT-7, design §6).
//
// The owner's side:
//   GET    /v1/bots/{id}/mcp                      the bot's MCP connections
//   POST   /v1/bots/{id}/mcp                      { name, url, preset?, token?, allowedTools? }
//   PATCH  /v1/bots/{id}/mcp/{mcpId}              { name?, url?, token?, allowedTools?, enabled? }
//   DELETE /v1/bots/{id}/mcp/{mcpId}
//   POST   /v1/bots/{id}/mcp/{mcpId}/tools        list the server's tools (read-only ones marked)
//   GET    /v1/bots/{id}/access                   { access, phones, perMinute, perDay }
//   PUT    /v1/bots/{id}/access
//
// The person's side:
//   POST   /v1/bots/chats/{botId}/block           the bot can no longer message them
//   DELETE /v1/bots/chats/{botId}/block
//   POST   /v1/bots/chats/{botId}/report          { reason }
//
// Server tokens are wrapped like API keys and never returned.

import type { Bot, BotMcp, BotsRepository } from "@saas/db/bots";
import { BOT_MCP_LIMITS, MCP_PRESETS, type BotAccessView, type BotMcpView } from "@saas/contracts/bots";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { parseBotPublicId } from "../ids.js";
import { listMcpTools } from "../mcp.js";
import { unwrapApiKey, wrapApiKey } from "../ai.js";
import { webhookProblem } from "./bot-api.js";
import type { Actor } from "./registry.js";

export interface ToolsDeps {
  repo: BotsRepository;
  now: () => Date;
  secret: string | undefined;
  /** Tests: the fetch the tool lister uses. */
  mcpFetch?: typeof fetch;
}

function mcpView(m: BotMcp): BotMcpView {
  return { id: m.id, name: m.name, url: m.url, preset: m.preset, hasToken: m.auth !== null, allowedTools: m.allowedTools, enabled: m.enabled };
}

async function ownBot(repo: BotsRepository, idParam: string, actor: Actor): Promise<Bot | null> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return null;
  const found = await repo.getBot(uuid);
  return found.ok && found.value.ownerUserId === actor.subjectId ? found.value : null;
}

const noBot = (requestId: string) => errorResponse("not_found", "Bot not found", 404, requestId);
const oops = (requestId: string) => errorResponse("internal_error", "An unexpected error occurred", 500, requestId);

/** The same rule as webhooks: a public HTTPS name. The connector reaches it from Anthropic, not from Up. */
function serverUrlProblem(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return "Required";
  const problem = webhookProblem(url.trim());
  return problem ? problem.replace(/^bad webhook: /, "").replace("webhook", "server") : null;
}

function toolsProblem(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > BOT_MCP_LIMITS.toolsMax) return null;
  const names = value.filter((t): t is string => typeof t === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(t));
  return names.length === value.length ? [...new Set(names)] : null;
}

export async function listMcp(requestId: string, actor: Actor, idParam: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const listed = await deps.repo.listMcp(bot.id);
  return listed.ok ? successResponse({ connections: listed.value.map(mcpView), presets: MCP_PRESETS }, requestId) : oops(requestId);
}

export async function addMcp(request: Request, requestId: string, actor: Actor, idParam: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const preset = typeof body.preset === "string" ? MCP_PRESETS.find((p) => p.id === body.preset) : undefined;
  if (body.preset !== undefined && !preset) return validationError(requestId, { preset: ["No such preset"] });
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : (preset?.name ?? "");
  const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : (preset?.url ?? "");
  const fields: Record<string, string[]> = {};
  if (!name || name.length > BOT_MCP_LIMITS.nameMax || !/^[A-Za-z0-9 _.-]+$/.test(name)) fields.name = [`1 to ${BOT_MCP_LIMITS.nameMax} letters, digits, spaces, _ . -`];
  const urlIssue = serverUrlProblem(url);
  if (urlIssue) fields.url = [urlIssue];
  const allowed = body.allowedTools === undefined ? [] : toolsProblem(body.allowedTools);
  if (!allowed) fields.allowedTools = ["A list of tool names"];
  const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : null;
  if (token && !deps.secret) return errorResponse("ai_unavailable", "Tokens can't be stored on this server yet", 503, requestId);
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const existing = await deps.repo.listMcp(bot.id);
  if (!existing.ok) return oops(requestId);
  if (existing.value.length >= BOT_MCP_LIMITS.perBot) {
    return errorResponse("too_many_connections", `A bot can have up to ${BOT_MCP_LIMITS.perBot} connections`, 409, requestId);
  }
  const id = crypto.randomUUID();
  const now = deps.now();
  const saved = await deps.repo.putMcp({
    id,
    botId: bot.id,
    name,
    url,
    preset: preset?.id ?? null,
    auth: token ? await wrapApiKey(deps.secret!, `${bot.id}:${id}`, token) : null,
    allowedTools: allowed!,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  });
  if (!saved.ok) {
    return saved.error.kind === "conflict"
      ? validationError(requestId, { name: ["This bot already has a connection with that name"] })
      : oops(requestId);
  }
  return successResponse({ connection: mcpView(saved.value) }, requestId, 201);
}

export async function updateMcp(request: Request, requestId: string, actor: Actor, idParam: string, mcpId: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const found = await deps.repo.getMcp(bot.id, mcpId);
  if (!found.ok) return errorResponse("not_found", "Connection not found", 404, requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const next: BotMcp = { ...found.value, updatedAt: deps.now() };
  const fields: Record<string, string[]> = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > BOT_MCP_LIMITS.nameMax) fields.name = ["1 to 40 characters"];
    else next.name = body.name.trim();
  }
  if (body.url !== undefined) {
    const issue = serverUrlProblem(body.url);
    if (issue) fields.url = [issue];
    else next.url = (body.url as string).trim();
  }
  if (body.allowedTools !== undefined) {
    const allowed = toolsProblem(body.allowedTools);
    if (!allowed) fields.allowedTools = ["A list of tool names"];
    else next.allowedTools = allowed;
  }
  if (body.enabled !== undefined) next.enabled = body.enabled === true;
  if (body.token !== undefined) {
    const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : null;
    if (token && !deps.secret) return errorResponse("ai_unavailable", "Tokens can't be stored on this server yet", 503, requestId);
    next.auth = token ? await wrapApiKey(deps.secret!, `${bot.id}:${mcpId}`, token) : null;
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const saved = await deps.repo.putMcp(next);
  return saved.ok ? successResponse({ connection: mcpView(saved.value) }, requestId) : oops(requestId);
}

export async function removeMcp(requestId: string, actor: Actor, idParam: string, mcpId: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const removed = await deps.repo.removeMcp(bot.id, mcpId);
  return removed.ok ? successResponse({ removed: true }, requestId) : oops(requestId);
}

export async function listTools(requestId: string, actor: Actor, idParam: string, mcpId: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const found = await deps.repo.getMcp(bot.id, mcpId);
  if (!found.ok) return errorResponse("not_found", "Connection not found", 404, requestId);
  const token = found.value.auth && deps.secret ? await unwrapApiKey(deps.secret, `${bot.id}:${mcpId}`, found.value.auth) : null;
  const listed = await listMcpTools(found.value.url, token, deps.mcpFetch);
  if (!listed.ok) return errorResponse("mcp_unreachable", listed.problem, 502, requestId);
  return successResponse({ tools: listed.tools }, requestId);
}

export async function getAccess(requestId: string, actor: Actor, idParam: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const [limits, listed] = await Promise.all([deps.repo.getLimits(bot.id), deps.repo.listAccess(bot.id)]);
  if (!limits.ok || !listed.ok) return oops(requestId);
  const view: BotAccessView = { access: bot.access, phones: listed.value.map((a) => a.phone), ...limits.value };
  return successResponse(view, requestId);
}

export async function putAccess(request: Request, requestId: string, actor: Actor, idParam: string, deps: ToolsDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const fields: Record<string, string[]> = {};
  const access = body.access === "listed" ? "listed" : body.access === "everyone" ? "everyone" : null;
  if (!access) fields.access = ["everyone or listed"];
  const phones = Array.isArray(body.phones) ? body.phones.map((p) => (typeof p === "string" ? p.replace(/[\s().-]/g, "") : "")) : [];
  if (phones.length > 500 || phones.some((p) => !/^\+[1-9]\d{7,14}$/.test(p))) fields.phones = ["Up to 500 numbers with their country codes"];
  const perMinute = Number(body.perMinute ?? 10);
  const perDay = Number(body.perDay ?? 200);
  if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > 60) fields.perMinute = ["1 to 60"];
  if (!Number.isInteger(perDay) || perDay < 1 || perDay > 1000) fields.perDay = ["1 to 1,000"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const saved = await deps.repo.setAccess(bot.id, access!, [...new Set(phones)], { perMinute, perDay }, deps.now());
  if (!saved.ok) return oops(requestId);
  return successResponse({ access: access!, phones: [...new Set(phones)], perMinute, perDay } satisfies BotAccessView, requestId);
}

export async function setBlock(requestId: string, actor: Actor, idParam: string, blocked: boolean, deps: ToolsDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return noBot(requestId);
  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return noBot(requestId);
  const saved = await deps.repo.setBlocked(uuid, actor.subjectId, blocked, deps.now());
  return saved.ok ? successResponse({ blocked }, requestId) : oops(requestId);
}

export async function report(request: Request, requestId: string, actor: Actor, idParam: string, deps: ToolsDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return noBot(requestId);
  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return noBot(requestId);
  const body = await readJsonObject(request);
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 1000) : "";
  if (!reason) return validationError(requestId, { reason: ["Say what's wrong"] });
  const saved = await deps.repo.addReport({ id: crypto.randomUUID(), botId: uuid, userId: actor.subjectId, reason, now: deps.now() });
  return saved.ok ? successResponse({ reported: true }, requestId, 201) : oops(requestId);
}

/** The MCP servers and tool allowlists for an AI reply: enabled connections with at least one allowed tool. */
export async function mcpForReply(
  repo: BotsRepository,
  secret: string,
  botId: string,
): Promise<{ name: string; url: string; token: string | null; allowedTools: string[] }[]> {
  const listed = await repo.listMcp(botId);
  if (!listed.ok) return [];
  const out: { name: string; url: string; token: string | null; allowedTools: string[] }[] = [];
  for (const m of listed.value) {
    if (!m.enabled || m.allowedTools.length === 0) continue;
    let token: string | null = null;
    if (m.auth) {
      try {
        token = await unwrapApiKey(secret, `${botId}:${m.id}`, m.auth);
      } catch {
        continue;
      }
    }
    out.push({ name: m.name, url: m.url, token, allowedTools: m.allowedTools });
  }
  return out;
}
