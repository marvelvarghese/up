// The Bot API (up-bots BT-4, design §4): Telegram's shape, so the libraries
// and habits people have for Telegram bots work here.
//
//   POST|GET /bot<token>/<method>   JSON, form or query parameters
//   → { ok: true, result } | { ok: false, error_code, description, parameters? }
//
// The token is the only credential. It is looked up by its SHA-256; the raw
// token is never stored or logged here.

import type { Bot, BotsRepository } from "@saas/db/bots";
import { BOT_CHAT_LIMITS, type BotButton, type BotChatMessage } from "@saas/contracts/bots";
import { BOT_TOKEN_RE, sha256Hex } from "../ids.js";
import { CHAT_ORIGIN, INBOX_ORIGIN } from "../objects.js";
import { chatStub, inboxStub } from "./chats.js";
import { commandsProblem } from "./registry.js";

export interface BotApiDeps {
  repo: BotsRepository;
  chats: DurableObjectNamespace;
  inboxes: DurableObjectNamespace;
  now: () => Date;
}

const BOT_API_PATH_RE = /^\/bot(\d{9,10}:[0-9A-Za-z]{35})\/([A-Za-z]{1,40})$/;

export function parseBotApiPath(pathname: string): { token: string; method: string } | null {
  const m = BOT_API_PATH_RE.exec(pathname);
  return m ? { token: m[1]!, method: m[2]! } : null;
}

class ApiError extends Error {
  constructor(
    readonly code: number,
    readonly description: string,
    readonly parameters?: Record<string, unknown>,
  ) {
    super(description);
  }
}

function ok(result: unknown): Response {
  return Response.json({ ok: true, result });
}

function fail(err: ApiError): Response {
  return Response.json(
    { ok: false, error_code: err.code, description: err.description, ...(err.parameters ? { parameters: err.parameters } : {}) },
    { status: err.code, ...(err.code === 429 ? { headers: { "retry-after": String(err.parameters?.retry_after ?? 1) } } : {}) },
  );
}

const badRequest = (what: string) => new ApiError(400, `Bad Request: ${what}`);

/** Parameters from the query, then a JSON or form body (Telegram accepts all three). */
async function readParams(request: Request, url: URL): Promise<Record<string, unknown>> {
  const params: Record<string, unknown> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  if (request.method !== "POST") return params;
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as unknown;
    if (body && typeof body === "object" && !Array.isArray(body)) Object.assign(params, body);
    else if (body !== null) throw badRequest("invalid JSON body");
  } else if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const form = await request.formData();
    form.forEach((value, key) => {
      if (typeof value === "string") params[key] = value;
    });
  }
  return params;
}

/** A form or query value that should be JSON (reply_markup, commands). */
function jsonParam(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw badRequest("can't parse JSON parameter");
  }
}

function intParam(value: unknown, name: string): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n)) throw badRequest(`${name} is required`);
  return n;
}

function textParam(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  if (!text.trim()) throw badRequest("message text is empty");
  if ([...text].length > BOT_CHAT_LIMITS.textMax) throw badRequest("message is too long");
  return text;
}

/** Telegram's inline keyboard as Up's buttons; a reply keyboard is refused (not in v1). */
export function inlineKeyboard(markup: unknown): BotButton[][] | undefined {
  if (markup === undefined || markup === null || markup === "") return undefined;
  const parsed = jsonParam(markup) as { inline_keyboard?: unknown };
  if (!parsed || typeof parsed !== "object") throw badRequest("can't parse reply keyboard markup");
  if (!("inline_keyboard" in parsed)) throw badRequest("only inline keyboards are supported");
  const rows = parsed.inline_keyboard;
  if (!Array.isArray(rows) || rows.length > BOT_CHAT_LIMITS.buttonsMaxRows) throw badRequest("too many keyboard rows");
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length === 0 || row.length > BOT_CHAT_LIMITS.buttonsMaxPerRow) {
      throw badRequest("keyboard rows must have 1 to 8 buttons");
    }
    return row.map((button: Record<string, unknown>) => {
      const text = typeof button?.text === "string" ? button.text.trim() : "";
      if (!text || [...text].length > BOT_CHAT_LIMITS.buttonTextMax) throw badRequest("button text is empty or too long");
      if (typeof button.callback_data === "string") {
        if (new TextEncoder().encode(button.callback_data).length > BOT_CHAT_LIMITS.callbackDataMaxBytes || !button.callback_data) {
          throw badRequest("BUTTON_DATA_INVALID");
        }
        return { text, callbackData: button.callback_data };
      }
      if (typeof button.url === "string") {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(button.url);
        } catch {
          throw badRequest("BUTTON_URL_INVALID");
        }
        if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") throw badRequest("BUTTON_URL_INVALID");
        return { text, url: parsedUrl.toString() };
      }
      throw badRequest("a button needs callback_data or url");
    });
  });
}

function toInlineKeyboard(buttons: BotButton[][] | undefined) {
  if (!buttons) return undefined;
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((b) => ("url" in b ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.callbackData })),
    ),
  };
}

function telegramUser(bot: Bot) {
  return { id: bot.number, is_bot: true, first_name: bot.displayName, username: bot.username };
}

function telegramMessage(bot: Bot, chatNumber: number, message: BotChatMessage) {
  const markup = toInlineKeyboard(message.buttons);
  return {
    message_id: message.id,
    from: telegramUser(bot),
    chat: { id: chatNumber, type: "private" },
    date: Math.floor(Date.parse(message.createdAt) / 1000),
    ...(message.editedAt ? { edit_date: Math.floor(Date.parse(message.editedAt) / 1000) } : {}),
    text: message.text,
    ...(message.replyTo ? { reply_to_message: { message_id: message.replyTo, chat: { id: chatNumber, type: "private" } } } : {}),
    ...(markup ? { reply_markup: markup } : {}),
  };
}

/** A webhook URL as Telegram allows: HTTPS, a name not an address, ports 443, 80, 88 or 8443. */
export function webhookProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "bad webhook: invalid URL";
  }
  if (url.protocol !== "https:") return "bad webhook: an HTTPS URL must be provided for webhook";
  if (url.username || url.password) return "bad webhook: credentials in the URL are not allowed";
  const host = url.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) {
    return "bad webhook: the host must be a public name";
  }
  if (url.port && !["443", "80", "88", "8443"].includes(url.port)) return "bad webhook: webhook can be set up only on ports 80, 88, 443 or 8443";
  return null;
}

async function chatFor(deps: BotApiDeps, bot: Bot, chatIdParam: unknown) {
  const chatNumber = intParam(chatIdParam, "chat_id");
  const chat = await deps.repo.getChatByNumber(bot.id, chatNumber);
  // A bot can only write to people who started it, and haven't blocked it.
  if (!chat.ok) throw badRequest("chat not found");
  const blocked = await deps.repo.isBlocked(bot.id, chat.value.userId);
  if (blocked.ok && blocked.value) throw new ApiError(403, "Forbidden: bot was blocked by the user");
  return chat.value;
}

async function spend(deps: BotApiDeps, bot: Bot): Promise<void> {
  const r = await inboxStub(deps.inboxes, bot.id).fetch(`${INBOX_ORIGIN}/spend`, { method: "POST" });
  if (r.status === 429) throw new ApiError(429, "Too Many Requests: retry after 1", { retry_after: 1 });
}

/** Telegram's chat actions. */
const CHAT_ACTIONS = [
  "typing",
  "upload_photo",
  "record_video",
  "upload_video",
  "record_voice",
  "upload_voice",
  "upload_document",
  "choose_sticker",
  "find_location",
  "record_video_note",
  "upload_video_note",
];

export async function handleBotApi(request: Request, url: URL, deps: BotApiDeps): Promise<Response> {
  const parsed = parseBotApiPath(url.pathname);
  if (!parsed || !BOT_TOKEN_RE.test(parsed.token)) return fail(new ApiError(404, "Not Found"));
  const found = await deps.repo.getBotByTokenHash(await sha256Hex(parsed.token));
  if (!found.ok || found.value.status === "deleted") return fail(new ApiError(401, "Unauthorized"));
  const bot = found.value;
  if (bot.status === "suspended") return fail(new ApiError(403, "Forbidden: bot was suspended"));

  try {
    const params = await readParams(request, url);
    switch (parsed.method.toLowerCase()) {
      case "getme":
        return ok({ ...telegramUser(bot), can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false });

      case "getupdates": {
        const query = new URLSearchParams();
        if (params.offset !== undefined) query.set("offset", String(intParam(params.offset, "offset")));
        if (params.limit !== undefined) query.set("limit", String(Math.min(Math.max(intParam(params.limit, "limit"), 1), 100)));
        if (params.timeout !== undefined) query.set("timeout", String(Math.min(Math.max(intParam(params.timeout, "timeout"), 0), 50)));
        const r = await inboxStub(deps.inboxes, bot.id).fetch(`${INBOX_ORIGIN}/updates?${query}`);
        if (r.status === 409) {
          throw new ApiError(409, "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first");
        }
        return ok(((await r.json()) as { updates: unknown[] }).updates);
      }

      case "setwebhook": {
        const target = typeof params.url === "string" ? params.url.trim() : "";
        const secret = typeof params.secret_token === "string" ? params.secret_token : null;
        if (secret !== null && !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) throw badRequest("secret token contains unallowed characters");
        if (target) {
          const problem = webhookProblem(target);
          if (problem) throw badRequest(problem);
        }
        await inboxStub(deps.inboxes, bot.id).fetch(`${INBOX_ORIGIN}/webhook`, {
          method: "PUT",
          body: JSON.stringify({ url: target || null, secret, dropPending: params.drop_pending_updates === true || params.drop_pending_updates === "true" }),
        });
        return Response.json({ ok: true, result: true, description: target ? "Webhook was set" : "Webhook was deleted" });
      }

      case "deletewebhook": {
        await inboxStub(deps.inboxes, bot.id).fetch(`${INBOX_ORIGIN}/webhook`, {
          method: "PUT",
          body: JSON.stringify({ url: null, dropPending: params.drop_pending_updates === true || params.drop_pending_updates === "true" }),
        });
        return Response.json({ ok: true, result: true, description: "Webhook was deleted" });
      }

      case "getwebhookinfo": {
        const r = await inboxStub(deps.inboxes, bot.id).fetch(`${INBOX_ORIGIN}/webhook`);
        const { webhook, pending } = (await r.json()) as {
          webhook: { url: string; lastErrorAt: number | null; lastError: string | null } | null;
          pending: number;
        };
        return ok({
          url: webhook?.url ?? "",
          has_custom_certificate: false,
          pending_update_count: pending,
          ...(webhook?.lastErrorAt ? { last_error_date: Math.floor(webhook.lastErrorAt / 1000), last_error_message: webhook.lastError } : {}),
          max_connections: 1,
        });
      }

      case "sendmessage": {
        const chat = await chatFor(deps, bot, params.chat_id);
        const text = textParam(params.text);
        const buttons = inlineKeyboard(params.reply_markup);
        const replyParams = jsonParam(params.reply_parameters) as { message_id?: unknown } | undefined;
        const replyTo = params.reply_to_message_id ?? replyParams?.message_id;
        await spend(deps, bot);
        const r = await chatStub(deps.chats, bot.id, chat.userId).fetch(`${CHAT_ORIGIN}/append`, {
          method: "POST",
          body: JSON.stringify({
            sender: "bot",
            text,
            ...(buttons ? { buttons } : {}),
            ...(replyTo !== undefined ? { replyTo: intParam(replyTo, "reply_to_message_id") } : {}),
          }),
        });
        if (r.status === 429) throw new ApiError(429, "Too Many Requests: retry after 1", { retry_after: 1 });
        const { message } = (await r.json()) as { message: BotChatMessage };
        await deps.repo.touchChat(bot.id, chat.userId, text, "bot", deps.now());
        return ok(telegramMessage(bot, chat.chatNumber, message));
      }

      case "editmessagetext":
      case "editmessagereplymarkup": {
        const chat = await chatFor(deps, bot, params.chat_id);
        const messageId = intParam(params.message_id, "message_id");
        const editText = parsed.method.toLowerCase() === "editmessagetext";
        const text = editText ? textParam(params.text) : undefined;
        const buttons = inlineKeyboard(params.reply_markup);
        const r = await chatStub(deps.chats, bot.id, chat.userId).fetch(`${CHAT_ORIGIN}/edit`, {
          method: "POST",
          body: JSON.stringify({ id: messageId, ...(text !== undefined ? { text } : {}), buttons: buttons ?? null }),
        });
        if (r.status === 404) throw badRequest("message to edit not found");
        const { message } = (await r.json()) as { message: BotChatMessage };
        return ok(telegramMessage(bot, chat.chatNumber, message));
      }

      case "deletemessage": {
        const chat = await chatFor(deps, bot, params.chat_id);
        const messageId = intParam(params.message_id, "message_id");
        const r = await chatStub(deps.chats, bot.id, chat.userId).fetch(`${CHAT_ORIGIN}/delete`, {
          method: "POST",
          body: JSON.stringify({ id: messageId }),
        });
        if (r.status === 404) throw badRequest("message to delete not found");
        return ok(true);
      }

      case "answercallbackquery": {
        // BT-9: the text is shown to the person who pressed, as a brief notice or (show_alert) a dialog.
        const tooOld = "query is too old and response timeout expired or query ID is invalid";
        const id = typeof params.callback_query_id === "string" ? params.callback_query_id : typeof params.callback_query_id === "number" ? String(params.callback_query_id) : "";
        // A press's id is the person's chat number for this bot, then when it was pressed (chats.ts).
        const parts = /^(\d{12})(\d{13})$/.exec(id);
        if (!parts) throw badRequest(tooOld);
        const age = deps.now().getTime() - Number(parts[2]);
        if (age > BOT_CHAT_LIMITS.answerWindowMs || age < -60_000) throw badRequest(tooOld);
        const chat = await deps.repo.getChatByNumber(bot.id, Number(parts[1]));
        // Only this bot's own chats: another bot's press id finds nothing here.
        if (!chat.ok) throw badRequest(tooOld);
        const text = typeof params.text === "string" ? params.text.trim() : "";
        if ([...text].length > BOT_CHAT_LIMITS.answerTextMax) throw badRequest("MESSAGE_TOO_LONG");
        const blocked = await deps.repo.isBlocked(bot.id, chat.value.userId);
        if (text && !(blocked.ok && blocked.value)) {
          await chatStub(deps.chats, bot.id, chat.value.userId).fetch(`${CHAT_ORIGIN}/answer`, {
            method: "POST",
            body: JSON.stringify({ callbackId: id, text, alert: params.show_alert === true || params.show_alert === "true" }),
          });
        }
        return ok(true);
      }

      case "sendchataction": {
        const chat = await chatFor(deps, bot, params.chat_id);
        if (typeof params.action !== "string" || !CHAT_ACTIONS.includes(params.action)) throw badRequest("wrong parameter action in request");
        // BT-9: Up's bots send text, so "typing" is the one action a person sees; the rest are accepted, as Telegram's are.
        if (params.action === "typing") {
          await chatStub(deps.chats, bot.id, chat.userId).fetch(`${CHAT_ORIGIN}/typing`, { method: "POST" });
        }
        return ok(true);
      }

      case "setmycommands": {
        const commands = jsonParam(params.commands);
        const checked = commandsProblem(commands);
        if ("problem" in checked) throw badRequest(checked.problem);
        const saved = await deps.repo.replaceCommands(bot.id, checked.commands);
        if (!saved.ok) throw new ApiError(500, "Internal Server Error");
        return ok(true);
      }

      case "getmycommands": {
        const listed = await deps.repo.listCommands(bot.id);
        return ok(listed.ok ? listed.value : []);
      }

      case "deletemycommands": {
        await deps.repo.replaceCommands(bot.id, []);
        return ok(true);
      }

      default:
        throw new ApiError(404, "Not Found: method not found");
    }
  } catch (err) {
    if (err instanceof ApiError) return fail(err);
    return fail(new ApiError(500, "Internal Server Error"));
  }
}
