// A person's bot chats (up-bots BT-3, design §3).
//
//   GET    /v1/bots/chats                          my bot chats, newest first
//   POST   /v1/bots/chats/{botId}/start            Start: sends "/start [payload]"
//   GET    /v1/bots/chats/{botId}/messages         a page (?before=), or what's new (?after=&wait=)
//   POST   /v1/bots/chats/{botId}/messages         send a message to the bot
//   POST   /v1/bots/chats/{botId}/callback         press a button of a bot's message
//   PATCH  /v1/bots/chats/{botId}                  its place in my list: pin, mute, archive, mark read (BT-10)
//   DELETE /v1/bots/chats/{botId}                  clear the chat and leave the list
//
// Every message and button press becomes an update in the bot's inbox, in
// Telegram's shape, for the bot's code (BT-4) or its AI (BT-6).

import { DEFAULT_BOT_LIMITS, type Bot, type BotsRepository, type BotChatRow, type BotChatStatePatch } from "@saas/db/bots";
import {
  BOT_CHAT_LIMITS,
  botPhotoPath,
  type BotChatMessage,
  type BotChatSummary,
  type PublicBot,
} from "@saas/contracts/bots";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { botPublicId, parseBotPublicId } from "../ids.js";
import { CHAT_ORIGIN, INBOX_ORIGIN } from "../objects.js";
import type { Actor } from "./registry.js";
import { answerWithAi, type AiDeps } from "./ai.js";

export interface ChatDeps {
  repo: BotsRepository;
  chats: DurableObjectNamespace;
  inboxes: DurableObjectNamespace;
  now: () => Date;
  /** For an AI bot (BT-6): how it answers, run after the person's message is stored. */
  ai?: Omit<AiDeps, "repo" | "now">;
  /** Runs work after the response (ctx.waitUntil); tests await it. */
  defer?: (work: Promise<unknown>) => void;
  /** A person's verified numbers, for bots open only to listed numbers (BT-7). */
  phonesOf?: (userId: string) => Promise<string[]>;
}

export type Refusal = { refused: Response };

export function chatStub(chats: DurableObjectNamespace, botUuid: string, userId: string): DurableObjectStub {
  return chats.get(chats.idFromName(`${botUuid}:${userId}`));
}

export function inboxStub(inboxes: DurableObjectNamespace, botUuid: string): DurableObjectStub {
  return inboxes.get(inboxes.idFromName(botUuid));
}

function summaryBot(bot: Bot): PublicBot {
  const id = botPublicId(bot.id);
  return {
    id,
    username: bot.username,
    displayName: bot.displayName,
    about: bot.about,
    description: bot.description,
    photo: bot.photo ? { url: botPhotoPath(id, bot.photo.version), version: bot.photo.version } : null,
    commands: [],
  };
}

/** A random chat number a bot knows a person by: twelve digits. */
function newChatNumber(): number {
  const buf = new Uint32Array(2);
  crypto.getRandomValues(buf);
  return 100_000_000_000 + ((buf[0]! * 4096 + (buf[1]! % 4096)) % 900_000_000_000);
}

function personName(value: unknown): string {
  const name = typeof value === "string" ? value.trim().slice(0, 64) : "";
  return name || "Up user";
}

/** Telegram's `from` and `chat` for this person, as this bot sees them. */
function telegramPerson(chat: BotChatRow, name: string) {
  return {
    from: { id: chat.chatNumber, is_bot: false, first_name: name },
    chat: { id: chat.chatNumber, type: "private", first_name: name },
  };
}

function commandEntities(text: string): { entities: { type: "bot_command"; offset: 0; length: number }[] } | Record<string, never> {
  const m = /^\/[A-Za-z0-9_]{1,32}(@[A-Za-z0-9_]+)?/.exec(text);
  return m ? { entities: [{ type: "bot_command", offset: 0, length: m[0].length }] } : {};
}

async function activeBot(repo: BotsRepository, idParam: string): Promise<Bot | null> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return null;
  const found = await repo.getBot(uuid);
  return found.ok && found.value.status === "active" ? found.value : null;
}

async function openChat(deps: ChatDeps, bot: Bot, userId: string): Promise<BotChatRow | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const made = await deps.repo.ensureChat(bot.id, userId, newChatNumber(), deps.now());
    if (made.ok) return made.value;
    if (made.error.kind !== "conflict") return null;
  }
  return null;
}

export async function pushUpdate(deps: Pick<ChatDeps, "inboxes">, botUuid: string, update: Record<string, unknown>): Promise<number> {
  const response = await inboxStub(deps.inboxes, botUuid).fetch(`${INBOX_ORIGIN}/push`, {
    method: "POST",
    body: JSON.stringify({ update }),
  });
  return ((await response.json()) as { updateId: number }).updateId;
}

const noBot = (requestId: string) => errorResponse("not_found", "Bot not found", 404, requestId);

function deliveredResponse(delivered: { message: BotChatMessage } | { limited: number } | null, requestId: string): Response {
  if (!delivered) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  if ("limited" in delivered) {
    const response = errorResponse("rate_limited", "You're writing to this bot too fast. Wait a little.", 429, requestId, {
      retryAfterSeconds: delivered.limited,
    });
    response.headers.set("retry-after", String(delivered.limited));
    return response;
  }
  return successResponse(delivered, requestId, 201);
}

export async function listChats(requestId: string, actor: Actor, deps: ChatDeps): Promise<Response> {
  const listed = await deps.repo.listChatsForUser(actor.subjectId, BOT_CHAT_LIMITS.chatsListMax);
  if (!listed.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  const chats = listed.value
    .filter((entry) => entry.bot.status === "active")
    .map((entry) => ({ bot: summaryBot(entry.bot), ...chatState(entry) }));
  return successResponse({ chats }, requestId);
}

/** A chat as the list shows it (BT-10: with its unread count, pin, mute and archive). */
function chatState(chat: BotChatRow): Omit<BotChatSummary, "bot"> {
  return {
    lastMessageAt: chat.lastMessageAt.toISOString(),
    lastText: chat.lastText,
    lastFrom: chat.lastFrom,
    unread: chat.unread,
    pinnedAt: chat.pinnedAt ? chat.pinnedAt.toISOString() : null,
    mutedUntil: chat.mutedUntil instanceof Date ? chat.mutedUntil.toISOString() : chat.mutedUntil,
    archived: chat.archived,
  };
}

/**
 * The chat's place in the person's own list (BT-10): pin, mute, archive, mark
 * read. Theirs alone: the bot is not told, and it changes nothing the bot can
 * do. Works for a blocked or suspended bot's chat too, since the chat is
 * still in the list.
 */
export async function updateChat(request: Request, requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const fields: Record<string, string[]> = {};
  const patch: BotChatStatePatch = {};
  for (const key of ["pinned", "archived", "read"] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") fields[key] = ["true or false"];
    else patch[key] = body[key] as boolean;
  }
  if (body.mutedUntil !== undefined) {
    const until = body.mutedUntil;
    if (until === null || until === "forever") patch.mutedUntil = until;
    else {
      const at = typeof until === "string" ? Date.parse(until) : Number.NaN;
      if (Number.isNaN(at) || at <= deps.now().getTime()) fields.mutedUntil = ['"forever", a time in the future, or null'];
      else patch.mutedUntil = new Date(at);
    }
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const saved = await deps.repo.setChatState(uuid, actor.subjectId, patch, deps.now());
  if (!saved.ok) {
    return saved.error.kind === "not_found"
      ? errorResponse("not_found", "You have no chat with this bot", 404, requestId)
      : errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
  return successResponse({ chat: chatState(saved.value) }, requestId);
}

/** A person's message to the bot: stored, listed, and handed to the bot as an update. */
/** Whether this person may write to this bot (BT-7): its access list, and their block. */
async function mayWrite(deps: ChatDeps, bot: Bot, actor: Actor, text: string, requestId: string): Promise<Response | null> {
  if (bot.access === "listed" && bot.ownerUserId !== actor.subjectId) {
    const phones = deps.phonesOf ? await deps.phonesOf(actor.subjectId) : [];
    const allowed = await deps.repo.isAllowed(bot.id, actor.subjectId, phones);
    if (!allowed.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    if (!allowed.value) return errorResponse("bot_private", "This bot is private.", 403, requestId);
  }
  const blocked = await deps.repo.isBlocked(bot.id, actor.subjectId);
  if (blocked.ok && blocked.value) {
    // Start again unblocks, as on Telegram; anything else waits for that.
    if (!/^\/start(\s|$)/.test(text)) {
      return errorResponse("bot_blocked", "You blocked this bot. Unblock it to write to it.", 409, requestId);
    }
    await deps.repo.setBlocked(bot.id, actor.subjectId, false, deps.now());
  }
  return null;
}

async function deliverFromPerson(
  deps: ChatDeps,
  bot: Bot,
  actor: Actor,
  text: string,
  name: string,
  replyTo?: number,
): Promise<{ message: BotChatMessage } | { limited: number } | null> {
  const chat = await openChat(deps, bot, actor.subjectId);
  if (!chat) return null;
  const limits = await deps.repo.getLimits(bot.id);
  const appended = await chatStub(deps.chats, bot.id, actor.subjectId).fetch(`${CHAT_ORIGIN}/append`, {
    method: "POST",
    body: JSON.stringify({
      sender: "user",
      text,
      ...(replyTo ? { replyTo } : {}),
      // If the bot's own limits cannot be read, the defaults hold rather than none.
      ...(bot.ownerUserId !== actor.subjectId ? { limits: limits.ok ? limits.value : DEFAULT_BOT_LIMITS } : {}),
    }),
  });
  if (appended.status === 429) return { limited: ((await appended.json()) as { retryAfter: number }).retryAfter };
  const { message } = (await appended.json()) as { message: BotChatMessage };
  await deps.repo.touchChat(bot.id, actor.subjectId, text, "user", deps.now());
  const person = telegramPerson(chat, name);
  // An AI bot answers itself; a bot with code gets the update.
  if (bot.kind === "ai" && deps.ai) {
    const work = answerWithAi({ ...deps.ai, repo: deps.repo, now: deps.now, chats: deps.chats }, bot, actor.subjectId, text).catch(() => undefined);
    if (deps.defer) deps.defer(work);
    else await work;
    return { message };
  }
  await pushUpdate(deps, bot.id, {
    message: {
      message_id: message.id,
      ...person,
      date: Math.floor(Date.parse(message.createdAt) / 1000),
      text,
      ...commandEntities(text),
      ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}),
    },
  });
  return { message };
}

export async function startChat(request: Request, requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const bot = await activeBot(deps.repo, idParam);
  if (!bot) return noBot(requestId);
  const body = (await readJsonObject(request)) ?? {};
  const payload = typeof body.payload === "string" ? body.payload.trim() : "";
  // Telegram's deep-link rule: up to 64 of A-Z, a-z, 0-9, _ and -.
  if (payload && !/^[A-Za-z0-9_-]{1,64}$/.test(payload)) return validationError(requestId, { payload: ["Up to 64 letters, digits, _ or -"] });
  const text = payload ? `/start ${payload}` : "/start";
  const refused = await mayWrite(deps, bot, actor, text, requestId);
  if (refused) return refused;
  const delivered = await deliverFromPerson(deps, bot, actor, text, personName(body.name));
  return deliveredResponse(delivered, requestId);
}

export async function sendMessage(request: Request, requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const bot = await activeBot(deps.repo, idParam);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || [...text].length > BOT_CHAT_LIMITS.textMax) {
    return validationError(requestId, { text: [`1 to ${BOT_CHAT_LIMITS.textMax} characters`] });
  }
  const replyTo = Number.isSafeInteger(body.replyTo) && (body.replyTo as number) > 0 ? (body.replyTo as number) : undefined;
  const refused = await mayWrite(deps, bot, actor, text, requestId);
  if (refused) return refused;
  const delivered = await deliverFromPerson(deps, bot, actor, text, personName(body.name), replyTo);
  return deliveredResponse(delivered, requestId);
}

export async function pressButton(request: Request, requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const bot = await activeBot(deps.repo, idParam);
  if (!bot) return noBot(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const messageId = Number(body.messageId);
  const data = typeof body.data === "string" ? body.data : "";
  const refused = await mayWrite(deps, bot, actor, "", requestId);
  if (refused) return refused;
  const chat = await deps.repo.getChat(bot.id, actor.subjectId);
  if (!chat.ok || !Number.isSafeInteger(messageId)) return errorResponse("not_found", "Message not found", 404, requestId);
  const got = await chatStub(deps.chats, bot.id, actor.subjectId).fetch(`${CHAT_ORIGIN}/get?id=${messageId}`);
  if (!got.ok) return errorResponse("not_found", "Message not found", 404, requestId);
  const { message } = (await got.json()) as { message: BotChatMessage };
  // Only a button the bot actually sent on that message can be pressed.
  const pressed = (message.buttons ?? []).flat().some((b) => "callbackData" in b && b.callbackData === data);
  if (message.from !== "bot" || !pressed) return errorResponse("not_found", "Button not found", 404, requestId);
  const callbackId = `${chat.value.chatNumber}${Date.now()}`;
  await pushUpdate(deps, bot.id, {
    callback_query: {
      id: callbackId,
      ...telegramPerson(chat.value, personName(body.name)),
      message: {
        message_id: message.id,
        chat: { id: chat.value.chatNumber, type: "private" },
        date: Math.floor(Date.parse(message.createdAt) / 1000),
        text: message.text,
      },
      chat_instance: String(chat.value.chatNumber),
      data,
    },
  });
  return successResponse({ callbackId }, requestId, 202);
}

export async function readMessages(url: URL, requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return noBot(requestId);
  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return noBot(requestId);
  const query = new URLSearchParams();
  for (const key of ["after", "before", "limit", "wait", "since", "signal"]) {
    const value = url.searchParams.get(key);
    if (value !== null && /^\d{1,12}$/.test(value)) query.set(key, value);
  }
  const response = await chatStub(deps.chats, uuid, actor.subjectId).fetch(`${CHAT_ORIGIN}/messages?${query}`);
  const blocked = await deps.repo.isBlocked(uuid, actor.subjectId);
  return successResponse({ ...((await response.json()) as object), blocked: blocked.ok && blocked.value }, requestId);
}

export async function leaveChat(requestId: string, actor: Actor, idParam: string, deps: ChatDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return noBot(requestId);
  await chatStub(deps.chats, uuid, actor.subjectId).fetch(`${CHAT_ORIGIN}/clear`, { method: "POST" });
  await deps.repo.hideChat(uuid, actor.subjectId);
  return successResponse({ left: true }, requestId);
}
