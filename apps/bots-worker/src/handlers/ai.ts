// AI bots, the owner's side and the reply (up-bots BT-6).
//
//   GET    /v1/bots/{id}/ai              settings, whether a key is set (its last four), the last error
//   PUT    /v1/bots/{id}/ai              { model, systemPrompt, greeting, knowledge, memoryTurns, effort }
//   PUT    /v1/bots/{id}/ai/key          { apiKey }  checked with Anthropic, then stored wrapped
//   DELETE /v1/bots/{id}/ai/key
//   POST   /v1/bots/{id}/ai/playground   { messages: [{ from, text }] } → { reply }  the same turn, for the owner
//
// The key is never returned by any route.

import type { Bot, BotAi, BotAiSettings, BotsRepository } from "@saas/db/bots";
import type { BotChatMessage, BotAiView } from "@saas/contracts/bots";
import {
  AI_LIMITS,
  AI_MODELS,
  anthropicClient,
  buildRequest,
  checkApiKey,
  streamReply,
  unwrapApiKey,
  wrapApiKey,
  type StreamingClient,
} from "../ai.js";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { parseBotPublicId } from "../ids.js";
import { CHAT_ORIGIN } from "../objects.js";
import { chatStub } from "./chats.js";
import { mcpForReply } from "./tools-access.js";
import type { Actor } from "./registry.js";

export interface AiDeps {
  repo: BotsRepository;
  now: () => Date;
  /** BOT_SECRETS_KEY; without it no key can be stored or used. */
  secret: string | undefined;
  /** Injectable for tests: the Anthropic client for a key. */
  client?: (apiKey: string) => StreamingClient;
  /** Injectable for tests: the key check. */
  checkKey?: (apiKey: string) => Promise<"ok" | "refused" | "unreachable">;
}

function view(ai: BotAi): BotAiView {
  return {
    model: ai.model,
    systemPrompt: ai.systemPrompt,
    greeting: ai.greeting,
    knowledge: ai.knowledge,
    memoryTurns: ai.memoryTurns,
    effort: ai.effort,
    key: ai.key ? { last4: ai.key.last4 } : null,
    lastError: ai.lastError,
    lastErrorAt: ai.lastErrorAt ? ai.lastErrorAt.toISOString() : null,
  };
}

async function ownBot(repo: BotsRepository, idParam: string, actor: Actor): Promise<Bot | null> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return null;
  const found = await repo.getBot(uuid);
  return found.ok && found.value.ownerUserId === actor.subjectId ? found.value : null;
}

const noBot = (requestId: string) => errorResponse("not_found", "Bot not found", 404, requestId);
const oops = (requestId: string) => errorResponse("internal_error", "An unexpected error occurred", 500, requestId);

export async function getAi(requestId: string, actor: Actor, idParam: string, deps: AiDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const ai = await deps.repo.getAi(bot.id);
  return ai.ok ? successResponse({ ai: view(ai.value) }, requestId) : oops(requestId);
}

export function settingsProblem(body: Record<string, unknown>): { settings: BotAiSettings } | { fields: Record<string, string[]> } {
  const fields: Record<string, string[]> = {};
  const text = (name: string, max: number): string => {
    const value = body[name];
    if (value === undefined) return "";
    if (typeof value !== "string") {
      fields[name] = ["Must be text"];
      return "";
    }
    if (value.length > max) fields[name] = [`At most ${max} characters`];
    return value;
  };
  const model = typeof body.model === "string" ? body.model : "claude-opus-5-5";
  if (!(AI_MODELS as readonly string[]).includes(model)) fields.model = [`One of ${AI_MODELS.join(", ")}`];
  const effort = typeof body.effort === "string" ? body.effort : "low";
  if (!["low", "medium", "high"].includes(effort)) fields.effort = ["low, medium or high"];
  const memoryTurns = body.memoryTurns === undefined ? 20 : Number(body.memoryTurns);
  if (!Number.isInteger(memoryTurns) || memoryTurns < 0 || memoryTurns > 100) fields.memoryTurns = ["0 to 100"];
  const settings: BotAiSettings = {
    model,
    systemPrompt: text("systemPrompt", AI_LIMITS.systemPromptMax),
    greeting: text("greeting", AI_LIMITS.greetingMax),
    knowledge: text("knowledge", AI_LIMITS.knowledgeMax),
    memoryTurns,
    effort: effort as BotAiSettings["effort"],
  };
  return Object.keys(fields).length > 0 ? { fields } : { settings };
}

export async function putAi(request: Request, requestId: string, actor: Actor, idParam: string, deps: AiDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const checked = settingsProblem(body);
  if ("fields" in checked) return validationError(requestId, checked.fields);
  const saved = await deps.repo.putAiSettings(bot.id, checked.settings, deps.now());
  return saved.ok ? successResponse({ ai: view(saved.value) }, requestId) : oops(requestId);
}

export async function putKey(request: Request, requestId: string, actor: Actor, idParam: string, deps: AiDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  if (!deps.secret) return errorResponse("ai_unavailable", "AI bots aren't set up on this server yet", 503, requestId);
  const body = await readJsonObject(request);
  const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(apiKey)) {
    return validationError(requestId, { apiKey: ["An Anthropic API key starts with sk-ant-"] });
  }
  const checked = await (deps.checkKey ?? checkApiKey)(apiKey);
  if (checked === "refused") return validationError(requestId, { apiKey: ["Anthropic refused this key"] });
  if (checked === "unreachable") return errorResponse("ai_unavailable", "Couldn't reach Anthropic to check the key. Try again.", 503, requestId);
  const saved = await deps.repo.setAiKey(bot.id, await wrapApiKey(deps.secret, bot.id, apiKey), deps.now());
  return saved.ok ? successResponse({ ai: view(saved.value) }, requestId) : oops(requestId);
}

export async function deleteKey(requestId: string, actor: Actor, idParam: string, deps: AiDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const saved = await deps.repo.setAiKey(bot.id, null, deps.now());
  return saved.ok ? successResponse({ ai: view(saved.value) }, requestId) : oops(requestId);
}

/** The owner tries the persona: the same request a person's message makes, answered whole. */
export async function playground(request: Request, requestId: string, actor: Actor, idParam: string, deps: AiDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  const raw = Array.isArray(body?.messages) ? (body!.messages as unknown[]) : [];
  const history: BotChatMessage[] = raw.slice(-40).flatMap((m, i) => {
    const item = m as { from?: unknown; text?: unknown };
    if ((item.from !== "user" && item.from !== "bot") || typeof item.text !== "string" || !item.text.trim()) return [];
    return [{ id: i + 1, from: item.from, text: item.text.slice(0, 4096), createdAt: new Date().toISOString() }];
  });
  if (!history.some((m) => m.from === "user")) return validationError(requestId, { messages: ["Say something to the bot"] });
  const ai = await deps.repo.getAi(bot.id);
  if (!ai.ok) return oops(requestId);
  if (!ai.value.key || !deps.secret) return errorResponse("ai_key_missing", "Add an Anthropic API key first", 412, requestId);
  const apiKey = await unwrapApiKey(deps.secret, bot.id, ai.value.key);
  const mcp = await mcpForReply(deps.repo, deps.secret, bot.id);
  const outcome = await streamReply(
    (deps.client ?? anthropicClient)(apiKey),
    buildRequest(ai.value, bot.displayName, history, mcp),
    async () => undefined,
  );
  if (outcome.kind === "failed") {
    await deps.repo.setAiError(bot.id, outcome.error, deps.now());
    return errorResponse("ai_failed", outcome.error, 502, requestId);
  }
  return successResponse({ reply: outcome.kind === "refused" ? REFUSED : outcome.text }, requestId);
}

/** "typing…" lasts five seconds; renewed a little sooner while an AI bot thinks. */
const TYPING_RENEW_MS = 4000;
const REFUSED = "I can't help with that.";
const UNAVAILABLE = "The bot is unavailable right now. Try again later.";
const NOT_SET_UP = "This bot isn't set up yet.";

async function botSays(chats: DurableObjectNamespace, bot: Bot, userId: string, text: string): Promise<BotChatMessage | null> {
  const r = await chatStub(chats, bot.id, userId).fetch(`${CHAT_ORIGIN}/append`, {
    method: "POST",
    body: JSON.stringify({ sender: "bot", text }),
  });
  if (!r.ok) return null;
  return ((await r.json()) as { message: BotChatMessage }).message;
}

async function edit(chats: DurableObjectNamespace, bot: Bot, userId: string, id: number, text: string): Promise<void> {
  await chatStub(chats, bot.id, userId).fetch(`${CHAT_ORIGIN}/edit`, { method: "POST", body: JSON.stringify({ id, text, quiet: true }) });
}

/**
 * Answers a person's message to an AI bot: the greeting for /start when one
 * is set, otherwise a streamed reply from Claude, shown as it grows.
 */
export async function answerWithAi(
  deps: AiDeps & { chats: DurableObjectNamespace },
  bot: Bot,
  userId: string,
  text: string,
): Promise<void> {
  const settled = async (reply: string) => {
    await deps.repo.touchChat(bot.id, userId, reply, "bot", deps.now());
  };
  const ai = await deps.repo.getAi(bot.id);
  if (!ai.ok) return;
  if (/^\/start(\s|$)/.test(text) && ai.value.greeting.trim()) {
    if (await botSays(deps.chats, bot, userId, ai.value.greeting.trim())) await settled(ai.value.greeting.trim());
    return;
  }
  if (!ai.value.key || !deps.secret) {
    if (await botSays(deps.chats, bot, userId, NOT_SET_UP)) await settled(NOT_SET_UP);
    await deps.repo.setAiError(bot.id, deps.secret ? "No Anthropic API key is set" : "BOT_SECRETS_KEY is not set on this server", deps.now());
    return;
  }

  const page = await chatStub(deps.chats, bot.id, userId).fetch(`${CHAT_ORIGIN}/messages?limit=${Math.max(1, ai.value.memoryTurns)}`);
  const { messages } = (await page.json()) as { messages: BotChatMessage[] };
  // BT-9: while Claude thinks the chat shows "typing…" (renewed, as it lasts
  // five seconds); the message appears with the first words and grows by edits.
  const typing = () => chatStub(deps.chats, bot.id, userId).fetch(`${CHAT_ORIGIN}/typing`, { method: "POST" }).then(() => undefined, () => undefined);
  await typing();
  let renew: ReturnType<typeof setInterval> | null = setInterval(() => void typing(), TYPING_RENEW_MS);
  const stopTyping = () => {
    if (renew) clearInterval(renew);
    renew = null;
  };
  let posted: BotChatMessage | null = null;
  const show = async (text: string) => {
    if (posted) return edit(deps.chats, bot, userId, posted.id, text);
    stopTyping();
    posted = await botSays(deps.chats, bot, userId, text);
  };

  let outcome: Awaited<ReturnType<typeof streamReply>>;
  try {
    const apiKey = await unwrapApiKey(deps.secret, bot.id, ai.value.key);
    const mcp = await mcpForReply(deps.repo, deps.secret, bot.id);
    outcome = await streamReply((deps.client ?? anthropicClient)(apiKey), buildRequest(ai.value, bot.displayName, messages, mcp), show);
  } finally {
    stopTyping();
  }
  const reply = outcome.kind === "answered" ? outcome.text : outcome.kind === "refused" ? REFUSED : UNAVAILABLE;
  await show(reply);
  if (!posted) return;
  await settled(reply);
  await deps.repo.setAiError(bot.id, outcome.kind === "failed" ? outcome.error : null, deps.now());
}
