// The bot registry (up-bots BT-2, design §2).
//
//   POST   /v1/bots                     create (owner)            → { bot, token }
//   GET    /v1/bots                     my bots
//   GET    /v1/bots/search?q=           find bots by name (anyone signed in)
//   GET    /v1/bots/by-username/{name}  one bot by name (anyone signed in)
//   GET    /v1/bots/{id}                one of my bots
//   PATCH  /v1/bots/{id}                name, about, description
//   DELETE /v1/bots/{id}                delete: frees the name, kills the token
//   POST   /v1/bots/{id}/token          rotate the token              → { token }
//   PUT    /v1/bots/{id}/commands       replace the command menu
//   PUT    /v1/bots/{id}/photo          the photo (raw image body)
//   DELETE /v1/bots/{id}/photo
//   GET    /v1/bots/{id}/photo          the photo (anyone signed in)
//
// The owner is the person the edge says is calling (`x-actor-subject-id`).
// Another person's bot answers exactly as a bot that doesn't exist.

import type { Bot, BotCommand, BotsRepository } from "@saas/db/bots";
import {
  BOT_COMMAND_RE,
  BOT_ERROR_CODES,
  BOT_LIMITS,
  BOT_USERNAME_RE,
  RESERVED_BOT_USERNAMES,
  botPhotoPath,
  type BotKind,
  type CreateBotResponse,
  type OwnedBot,
  type PublicBot,
} from "@saas/contracts/bots";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { clearBotChats } from "./erase.js";
import { botPublicId, newBotId, newBotNumber, newBotToken, parseBotPublicId, photoVersion, sha256Hex } from "../ids.js";

export interface Actor {
  subjectId: string;
  subjectType: string;
}

export interface RegistryDeps {
  repo: BotsRepository;
  now: () => Date;
}

/** What deleting a bot needs beyond the database: its Durable Objects. */
export interface DeleteBotDeps extends RegistryDeps {
  /** null where the objects are not bound: nothing is deleted then (503), since their contents could not be. */
  objects: {
    clearChat: (botId: string, userId: string) => Promise<void>;
    eraseInbox: (botId: string) => Promise<void>;
  } | null;
}

/** Chats a bot's deletion clears before it answers; the scheduled sweep clears the rest. */
export const DELETE_BOT_CHATS_PER_REQUEST = 200;

function publicView(bot: Bot, commands: BotCommand[]): PublicBot {
  const id = botPublicId(bot.id);
  return {
    id,
    username: bot.username,
    displayName: bot.displayName,
    about: bot.about,
    description: bot.description,
    photo: bot.photo ? { url: botPhotoPath(id, bot.photo.version), version: bot.photo.version } : null,
    commands,
  };
}

function ownedView(bot: Bot, commands: BotCommand[]): OwnedBot {
  return {
    ...publicView(bot, commands),
    kind: bot.kind,
    access: bot.access,
    status: bot.status === "suspended" ? "suspended" : "active",
    number: bot.number,
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
  };
}

export function usernameProblem(username: unknown): string | null {
  if (typeof username !== "string" || !BOT_USERNAME_RE.test(username)) {
    return "A bot's name is 5 to 32 letters, digits or _, starts with a letter and ends in “bot”";
  }
  const lower = username.toLowerCase();
  if ((RESERVED_BOT_USERNAMES as readonly string[]).includes(lower) || /^up_/.test(lower)) {
    return "That name is reserved";
  }
  return null;
}

function textField(value: unknown, max: number, name: string, fields: Record<string, string[]>, required = false): string | undefined {
  if (value === undefined) {
    if (required) fields[name] = ["Required"];
    return undefined;
  }
  if (typeof value !== "string") {
    fields[name] = ["Must be text"];
    return undefined;
  }
  const trimmed = value.trim();
  if (required && trimmed === "") fields[name] = ["Required"];
  else if ([...trimmed].length > max) fields[name] = [`At most ${max} characters`];
  return trimmed;
}

/** One of the caller's bots, or null: someone else's is as good as missing. */
async function ownBot(repo: BotsRepository, idParam: string, actor: Actor): Promise<Bot | null> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return null;
  const found = await repo.getBot(uuid);
  if (!found.ok || found.value.ownerUserId !== actor.subjectId) return null;
  return found.value;
}

async function commandsOf(repo: BotsRepository, bot: Bot): Promise<BotCommand[]> {
  const listed = await repo.listCommands(bot.id);
  return listed.ok ? listed.value : [];
}

const notYours = (requestId: string) => errorResponse("not_found", "Bot not found", 404, requestId);

export async function createBot(request: Request, requestId: string, actor: Actor, deps: RegistryDeps): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const fields: Record<string, string[]> = {};
  const usernameIssue = usernameProblem(body.username);
  if (usernameIssue) fields.username = [usernameIssue];
  const displayName = textField(body.displayName, BOT_LIMITS.displayNameMax, "displayName", fields, true);
  const kind: BotKind = body.kind === "ai" ? "ai" : "code";
  if (body.kind !== undefined && body.kind !== "ai" && body.kind !== "code") fields.kind = ["Must be code or ai"];
  if (Object.keys(fields).length > 0) {
    if (fields.username && !fields.displayName && !fields.kind) {
      return errorResponse(BOT_ERROR_CODES.usernameInvalid, fields.username[0]!, 422, requestId, { fields });
    }
    return validationError(requestId, fields);
  }

  const count = await deps.repo.countBotsByOwner(actor.subjectId);
  if (!count.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  if (count.value >= BOT_LIMITS.perOwner) {
    return errorResponse(BOT_ERROR_CODES.tooManyBots, `You can have up to ${BOT_LIMITS.perOwner} bots`, 409, requestId);
  }

  // A number or token collision is astronomically unlikely; a name collision is not.
  for (let attempt = 0; attempt < 3; attempt++) {
    const number = newBotNumber();
    const token = newBotToken(number);
    const created = await deps.repo.createBot({
      id: newBotId(),
      number,
      ownerUserId: actor.subjectId,
      username: body.username as string,
      displayName: displayName!,
      kind,
      tokenHash: await sha256Hex(token),
      now: deps.now(),
    });
    if (created.ok) {
      const response: CreateBotResponse = { bot: ownedView(created.value, []), token };
      return successResponse(response, requestId, 201);
    }
    if (created.error.kind === "conflict" && created.error.on === "username") {
      return errorResponse(BOT_ERROR_CODES.usernameTaken, "That name is taken", 409, requestId);
    }
    if (created.error.kind !== "conflict") break;
  }
  return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
}

export async function listMyBots(requestId: string, actor: Actor, deps: RegistryDeps): Promise<Response> {
  const listed = await deps.repo.listBotsByOwner(actor.subjectId);
  if (!listed.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  const bots = await Promise.all(listed.value.map(async (bot) => ownedView(bot, await commandsOf(deps.repo, bot))));
  return successResponse({ bots }, requestId);
}

export async function getMyBot(requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  return successResponse({ bot: ownedView(bot, await commandsOf(deps.repo, bot)) }, requestId);
}

export async function updateBot(request: Request, requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const unknown = Object.keys(body).filter((k) => !["displayName", "about", "description"].includes(k));
  const fields: Record<string, string[]> = Object.fromEntries(unknown.map((k) => [k, ["Unsupported field"]]));
  const displayName = textField(body.displayName, BOT_LIMITS.displayNameMax, "displayName", fields);
  if (displayName === "") fields.displayName = ["Required"];
  const about = textField(body.about, BOT_LIMITS.aboutMax, "about", fields);
  const description = textField(body.description, BOT_LIMITS.descriptionMax, "description", fields);
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const updated = await deps.repo.updateBot(
    bot.id,
    {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(about !== undefined ? { about } : {}),
      ...(description !== undefined ? { description } : {}),
    },
    deps.now(),
  );
  if (!updated.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  return successResponse({ bot: ownedView(updated.value, await commandsOf(deps.repo, updated.value)) }, requestId);
}

/**
 * DELETE /v1/bots/{id}: the bot is gone, and so is everything kept about it
 * (HD-9; specs/epics/up-launch/retention.md).
 *
 * 1. One atomic batch retires it: its commands, its AI persona, knowledge
 *    and wrapped key, its tool connections and their wrapped tokens, who may
 *    use it, its limits, blocks and reports are deleted; its names are
 *    scrubbed and its token can never match again. From here the bot cannot
 *    be used.
 * 2. Its update queue, its webhook address and the webhook's secret are
 *    erased.
 * 3. Its chats are cleared, each one's messages and then its row, up to
 *    DELETE_BOT_CHATS_PER_REQUEST of them here; `pending` says more remain,
 *    and the scheduled sweep clears those.
 */
export async function deleteBot(requestId: string, actor: Actor, idParam: string, deps: DeleteBotDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  if (!deps.objects) return errorResponse("service_unavailable", "Bots unavailable", 503, requestId);
  const deleted = await deps.repo.deleteBot(bot.id, deps.now());
  if (!deleted.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  let pending = true;
  try {
    await deps.objects.eraseInbox(bot.id);
    const cleared = await clearBotChats({ repo: deps.repo, clearChat: deps.objects.clearChat }, bot.id, { left: DELETE_BOT_CHATS_PER_REQUEST });
    pending = !cleared || cleared.more;
  } catch {
    // The bot is retired; the sweep finishes its chats.
  }
  return successResponse({ deleted: true, pending }, requestId);
}

export async function rotateToken(requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  const token = newBotToken(bot.number);
  const rotated = await deps.repo.setToken(bot.id, await sha256Hex(token), deps.now());
  if (!rotated.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  return successResponse({ token }, requestId);
}

export function commandsProblem(value: unknown): { commands: BotCommand[] } | { problem: string } {
  if (!Array.isArray(value)) return { problem: "commands must be a list" };
  if (value.length > BOT_LIMITS.commandsMax) return { problem: `At most ${BOT_LIMITS.commandsMax} commands` };
  const seen = new Set<string>();
  const commands: BotCommand[] = [];
  for (const entry of value) {
    const command = typeof entry?.command === "string" ? entry.command.replace(/^\//, "").toLowerCase() : "";
    const description = typeof entry?.description === "string" ? entry.description.trim() : "";
    if (!BOT_COMMAND_RE.test(command)) return { problem: `“${command}” isn't a command name: lower-case letters, digits and _` };
    if (!description || [...description].length > BOT_LIMITS.commandDescriptionMax) {
      return { problem: `Describe /${command} in 1 to ${BOT_LIMITS.commandDescriptionMax} characters` };
    }
    if (seen.has(command)) return { problem: `/${command} is listed twice` };
    seen.add(command);
    commands.push({ command, description });
  }
  return { commands };
}

export async function setCommands(request: Request, requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  const body = await readJsonObject(request);
  if (!body) return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  const checked = commandsProblem(body.commands);
  if ("problem" in checked) return validationError(requestId, { commands: [checked.problem] });
  const saved = await deps.repo.replaceCommands(bot.id, checked.commands);
  if (!saved.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  return successResponse({ commands: saved.value }, requestId);
}

/** The image's type from its first bytes: only WebP and JPEG, as profile photos. */
export function sniffImage(bytes: Uint8Array): "image/webp" | "image/jpeg" | null {
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function putPhoto(request: Request, requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > BOT_LIMITS.photoMaxBytes) {
    return errorResponse("payload_too_large", `A bot's photo is at most ${BOT_LIMITS.photoMaxBytes / 1024} KiB`, 413, requestId);
  }
  const type = sniffImage(bytes);
  if (!type) return errorResponse("unsupported_media_type", "A bot's photo is a WebP or JPEG image", 415, requestId);
  const version = await photoVersion(bytes);
  const saved = await deps.repo.putPhoto(bot.id, { type, data: toBase64(bytes), version }, deps.now());
  if (!saved.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  return successResponse({ bot: ownedView(saved.value, await commandsOf(deps.repo, saved.value)) }, requestId);
}

export async function deletePhoto(requestId: string, actor: Actor, idParam: string, deps: RegistryDeps): Promise<Response> {
  const bot = await ownBot(deps.repo, idParam, actor);
  if (!bot) return notYours(requestId);
  const saved = await deps.repo.deletePhoto(bot.id, deps.now());
  if (!saved.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  return successResponse({ bot: ownedView(saved.value, await commandsOf(deps.repo, saved.value)) }, requestId);
}

export async function getPhoto(request: Request, requestId: string, idParam: string, deps: RegistryDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return errorResponse("not_found", "Photo not found", 404, requestId);
  const found = await deps.repo.getPhoto(uuid);
  if (!found.ok) return errorResponse("not_found", "Photo not found", 404, requestId);
  const etag = `"${found.value.version}"`;
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  const bytes = Uint8Array.from(atob(found.value.data), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      "content-type": found.value.type,
      etag,
      // Versioned URL (?v=): the bytes behind one never change.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function getByUsername(requestId: string, name: string, deps: RegistryDeps): Promise<Response> {
  const found = await deps.repo.getBotByUsername(name.toLowerCase());
  if (!found.ok || found.value.status !== "active") return errorResponse("not_found", "Bot not found", 404, requestId);
  return successResponse({ bot: publicView(found.value, await commandsOf(deps.repo, found.value)) }, requestId);
}

export async function searchBots(url: URL, requestId: string, deps: RegistryDeps): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{1,32}$/.test(q)) return successResponse({ bots: [] }, requestId);
  const found = await deps.repo.searchBots(q, BOT_LIMITS.searchMax);
  if (!found.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  // The menu isn't needed to list them; it comes with the bot when it's opened.
  return successResponse({ bots: found.value.map((bot) => publicView(bot, [])) }, requestId);
}
