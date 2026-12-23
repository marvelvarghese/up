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

// ── Bot chats (BT-3) ─────────────────────────────────────────
//
// One chat per person and bot. Messages are numbered per chat (`id`, from 1),
// as Telegram's message_id is. NOT END-TO-END ENCRYPTED.

export const BOT_CHAT_LIMITS = {
  textMax: 4096,
  callbackDataMaxBytes: 64,
  buttonTextMax: 64,
  buttonsMaxRows: 8,
  buttonsMaxPerRow: 8,
  /** The newest messages a chat keeps; older ones are dropped. */
  keep: 1000,
  page: 50,
  /** Seconds a `wait` poll may hold. */
  waitMaxSeconds: 25,
  chatsListMax: 200,
  /** How long "typing…" shows after sendChatAction, unless the bot's message arrives first (BT-9). */
  typingMs: 5000,
  /** The longest text answerCallbackQuery may show, as Telegram's (BT-9). */
  answerTextMax: 200,
  /** How long after a button press its answer is still taken, and how long an answer waits for the person's screen. */
  answerWindowMs: 5 * 60_000,
  answerKeepMs: 60_000,
} as const;

/** One button of an inline keyboard: it either sends `callbackData` to the bot, or opens `url`. */
export type BotButton = { text: string; callbackData: string } | { text: string; url: string };

export interface BotChatMessage {
  id: number;
  from: "user" | "bot";
  text: string;
  buttons?: BotButton[][];
  replyTo?: number;
  createdAt: string;
  editedAt?: string;
  /** In a `since` poll only: the bot deleted it. */
  deleted?: true;
}

export interface BotChatSummary {
  bot: PublicBot;
  lastMessageAt: string;
  lastText: string;
  lastFrom: "user" | "bot";
  /** BT-10: the bot's messages since the person last read the chat. Absent from a server before BT-10. */
  unread?: number;
  /** When the person pinned the chat, or null. */
  pinnedAt?: string | null;
  /** `"forever"`, an ISO 8601 time the mute ends, or null: the same shape an encrypted chat's mute has. */
  mutedUntil?: string | null;
  archived?: boolean;
}

/** `PATCH /v1/bots/chats/{botId}` (BT-10): the chat's place in the person's list. Only what is given changes. */
export interface UpdateBotChatRequest {
  pinned?: boolean;
  /** `"forever"`, an ISO 8601 time in the future, or null to unmute. */
  mutedUntil?: string | null;
  archived?: boolean;
  /** `true`: the person has read the chat. `false`: they marked it unread. */
  read?: boolean;
}

export interface UpdateBotChatResponse {
  chat: Omit<BotChatSummary, "bot">;
}

export interface ListBotChatsResponse {
  chats: BotChatSummary[];
}

/**
 * Something for the person's screen that is not a message (BT-9): the bot is
 * typing (`remainingMs` more, unless its message arrives first), or its
 * answer to a button press (a brief notice, or a dialog when `alert`).
 * Numbered per chat; a poll with `signal` gets those after it.
 */
export type BotChatSignal =
  | { id: number; kind: "typing"; remainingMs: number }
  | { id: number; kind: "answer"; text: string; alert: boolean };

export interface BotChatMessagesResponse {
  messages: BotChatMessage[];
  /** The newest signal's id (0 when none yet), for the next poll's `signal`. */
  signal?: number;
  /** Signals after the poll's `signal`; without one, only whether the bot is typing now. */
  signals?: BotChatSignal[];
  /** The highest message id in this chat (0 when empty), for the next `after` poll. */
  latest: number;
  /** The chat's revision: poll with `since` to get new, edited and deleted messages after it. */
  rev: number;
  /** Whether the person blocked this bot (BT-7). */
  blocked?: boolean;
}

export interface SendBotMessageRequest {
  text: string;
  replyTo?: number;
  /** The person's name as the bot sees it (Telegram's first_name); the person's own display name. */
  name?: string;
}

export interface BotCallbackRequest {
  messageId: number;
  data: string;
  name?: string;
}

export interface StartBotChatRequest {
  /** A deep-link payload (`/b/weatherbot?start=paris`): sent as `/start paris`. */
  payload?: string;
  name?: string;
}

// ── Webhook, as the owner sees it in Bot Studio (BT-5) ───────

export interface BotWebhookInfo {
  url: string | null;
  hasSecret: boolean;
  /** Updates waiting to be delivered (or fetched with getUpdates). */
  pending: number;
  lastError: string | null;
  lastErrorAt: string | null;
}

/** Where Bot Studio is served, per environment: up-bot-studio-<env>.<account>.workers.dev. */
export const BOT_STUDIO_WORKER_PREFIX = "up-bot-studio";

// ── AI bots (BT-6) ───────────────────────────────────────────

export const BOT_AI_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;

export interface BotAiView {
  model: string;
  systemPrompt: string;
  greeting: string;
  knowledge: string;
  memoryTurns: number;
  effort: "low" | "medium" | "high";
  /** Which key is set: its last four characters. The key itself is never returned. */
  key: { last4: string } | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface UpdateBotAiRequest {
  model: string;
  systemPrompt: string;
  greeting: string;
  knowledge: string;
  memoryTurns: number;
  effort: "low" | "medium" | "high";
}

// ── Tools and limits (BT-7) ──────────────────────────────────

export const BOT_MCP_LIMITS = { perBot: 5, nameMax: 40, toolsMax: 100 } as const;

/**
 * Ready-made MCP connections: the URL is filled in, and when the tools are
 * listed only the read-only ones start ticked. The owner can widen or narrow
 * the list.
 */
export interface McpPreset {
  id: string;
  name: string;
  url: string;
  description: string;
  /** Whether the server needs a token (pasted by the owner). */
  needsToken: boolean;
  tokenHint?: string;
}

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "deepwiki",
    name: "DeepWiki",
    url: "https://mcp.deepwiki.com/mcp",
    description: "Read the documentation of public GitHub repositories.",
    needsToken: false,
  },
  {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    url: "https://docs.mcp.cloudflare.com/mcp",
    description: "Search Cloudflare's documentation.",
    needsToken: false,
  },
  {
    id: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    description: "Read repositories, issues and pull requests.",
    needsToken: true,
    tokenHint: "A fine-grained GitHub token with read access",
  },
] as const;

/** A tool whose name says it changes something is never ticked by default. */
export const WRITE_TOOL_RE = /(create|update|delete|remove|send|write|post|put|patch|edit|merge|push|close|add|set|assign|move|archive|publish|upload|run|execute|trigger|cancel|approve|invite|transfer|pay)/i;

export function looksReadOnly(toolName: string): boolean {
  return !WRITE_TOOL_RE.test(toolName);
}

export interface BotMcpView {
  id: string;
  name: string;
  url: string;
  preset: string | null;
  hasToken: boolean;
  allowedTools: string[];
  enabled: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface BotAccessView {
  access: BotAccess;
  phones: string[];
  perMinute: number;
  perDay: number;
}
