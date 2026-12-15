// Bots (up-bots): the registry (BT-2). Bot chats, the Bot API and AI bots
// extend this file in their own tasks.
//
// Bot chats are NOT end-to-end encrypted: a bot has to read a message to
// answer it. Everything here travels over TLS to Up's server.

/** 5 to 32 characters, letters, digits and _, starting with a letter, ending in "bot". */
export const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{1,28}[Bb][Oo][Tt]$/;

export const BOT_LIMITS = {
  perOwner: 20,
  displayNameMax: 64,
  aboutMax: 120,
  descriptionMax: 512,
  commandsMax: 100,
  commandMax: 32,
  commandDescriptionMax: 256,
  photoMaxBytes: 65_536,
  searchMax: 20,
} as const;

/** `/start`-style command names: lower-case letters, digits and _, 1 to 32. */
export const BOT_COMMAND_RE = /^[a-z0-9_]{1,32}$/;

/** Names nobody may take, beside any starting with "up_". */
export const RESERVED_BOT_USERNAMES = [
  "upbot",
  "up_bot",
  "adminbot",
  "admin_bot",
  "supportbot",
  "support_bot",
  "helpbot",
  "securitybot",
  "officialbot",
  "botfatherbot",
  "systembot",
  "rootbot",
] as const;

export type BotKind = "code" | "ai";
export type BotAccess = "everyone" | "listed";

export interface BotCommand {
  command: string;
  description: string;
}

/** What anyone signed in sees of a bot. */
export interface PublicBot {
  id: string;
  username: string;
  displayName: string;
  about: string;
  description: string;
  photo: { url: string; version: string } | null;
  commands: BotCommand[];
}

/** What the bot's owner sees. */
export interface OwnedBot extends PublicBot {
  kind: BotKind;
  access: BotAccess;
  status: "active" | "suspended";
  /** The public half of the token: `123456789`. */
  number: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBotRequest {
  username: string;
  displayName: string;
  kind?: BotKind;
}

/** The token is in this answer once, and in a rotation's answer; never again. */
export interface CreateBotResponse {
  bot: OwnedBot;
  token: string;
}

export interface RotateBotTokenResponse {
  token: string;
}

export interface UpdateBotRequest {
  displayName?: string;
  about?: string;
  description?: string;
}

export interface BotResponse {
  bot: OwnedBot;
}

export interface ListBotsResponse {
  bots: OwnedBot[];
}

export interface PublicBotResponse {
  bot: PublicBot;
}

export interface SearchBotsResponse {
  bots: PublicBot[];
}

export interface SetBotCommandsRequest {
  commands: BotCommand[];
}

export const BOT_ERROR_CODES = {
  usernameTaken: "username_taken",
  usernameInvalid: "username_invalid",
  tooManyBots: "too_many_bots",
} as const;

export function botPhotoPath(botId: string, version: string): string {
  return `/v1/bots/${botId}/photo?v=${encodeURIComponent(version)}`;
}
