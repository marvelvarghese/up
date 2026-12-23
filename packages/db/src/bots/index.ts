import type { SqlExecutor, SqlRow } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import { isMissingTable } from "../d1/errors.js";

// bots_bots and bots_commands (migration 300, up-bots BT-2). The rules
// (names, lengths, who may change what) live in apps/bots-worker; this file
// only stores. Every write that spans tables is one atomic batch.

export type BotKind = "code" | "ai";
export type BotAccess = "everyone" | "listed";
export type BotStatus = "active" | "suspended" | "deleted";

export interface Bot {
  id: string;
  number: number;
  ownerUserId: string;
  username: string;
  displayName: string;
  about: string;
  description: string;
  kind: BotKind;
  access: BotAccess;
  status: BotStatus;
  photo: { type: string; version: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BotCommand {
  command: string;
  description: string;
}

export type BotsResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { kind: "not_found" } | { kind: "conflict"; on: "username" | "number" | "token" } | { kind: "internal"; message: string } };

export interface CreateBotInput {
  id: string;
  number: number;
  ownerUserId: string;
  username: string;
  displayName: string;
  kind: BotKind;
  tokenHash: string;
  now: Date;
}

export interface UpdateBotInput {
  displayName?: string;
  about?: string;
  description?: string;
}

export interface BotChatRow {
  botId: string;
  userId: string;
  chatNumber: number;
  startedAt: Date;
  lastMessageAt: Date;
  lastText: string;
  lastFrom: "user" | "bot";
  /** The bot's messages since the person last read the chat (BT-10). */
  unread: number;
  pinnedAt: Date | null;
  /** `"forever"`, or when the mute ends. */
  mutedUntil: "forever" | Date | null;
  archived: boolean;
}

/** What a person may change about a bot chat's place in their list (BT-10). `undefined`: leave it. */
export interface BotChatStatePatch {
  pinned?: boolean;
  mutedUntil?: "forever" | Date | null;
  archived?: boolean;
  /** `true`: the person has read the chat. `false`: they marked it unread (it counts at least one). */
  read?: boolean;
}

export interface BotChatListEntry extends BotChatRow {
  bot: Bot;
}

export type AiEffort = "low" | "medium" | "high";

export interface BotAiSettings {
  model: string;
  systemPrompt: string;
  greeting: string;
  knowledge: string;
  memoryTurns: number;
  effort: AiEffort;
}

export interface BotAi extends BotAiSettings {
  botId: string;
  key: { ciphertext: string; iv: string; last4: string } | null;
  lastError: string | null;
  lastErrorAt: Date | null;
  updatedAt: Date;
}

export const DEFAULT_AI_SETTINGS: BotAiSettings = {
  model: "claude-opus-5-5",
  systemPrompt: "",
  greeting: "",
  knowledge: "",
  memoryTurns: 20,
  effort: "low",
};

export interface BotMcp {
  id: string;
  botId: string;
  name: string;
  url: string;
  preset: string | null;
  auth: { ciphertext: string; iv: string } | null;
  allowedTools: string[];
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface BotLimits {
  perMinute: number;
  perDay: number;
}

export const DEFAULT_BOT_LIMITS: BotLimits = { perMinute: 10, perDay: 200 };

export interface BotsRepository {
  // Account deletion (BT-8)
  /**
   * The bots a person has a chat with (a page), and the bots they own,
   * with the deleted ones that are not fully erased yet (HD-9).
   */
  personalFootprint(userId: string, chatsLimit: number): Promise<BotsResult<{ chatsWith: string[]; owned: string[] }>>;
  /**
   * Retires a bot (HD-9): every row about it goes but its number and the
   * list of who has a chat with it, which is the work list for clearing those
   * chats; its names are scrubbed and its token is dead. What goes: its
   * commands, its AI persona, knowledge and wrapped key, its tool
   * connections and their wrapped tokens, who may use it, its limits, blocks
   * and reports. Idempotent.
   */
  retireBot(botId: string, now: Date): Promise<BotsResult<true>>;
  /** A page of the people who have a chat with a bot. */
  chatUsers(botId: string, limit: number): Promise<BotsResult<string[]>>;
  /** Forget chats whose messages have been cleared. */
  forgetChats(botId: string, userIds: string[]): Promise<BotsResult<true>>;
  /** Deleted bots not fully erased yet: chats still to clear, or deleted before deleting erased everything. */
  pendingErasures(limit: number): Promise<BotsResult<string[]>>;
  /** Erases what is about the person on other people's bots: their chats, blocks, reports, and listings by account. */
  erasePersonRows(userId: string): Promise<BotsResult<true>>;
  // Tools and limits (BT-7)
  listMcp(botId: string): Promise<BotsResult<BotMcp[]>>;
  getMcp(botId: string, id: string): Promise<BotsResult<BotMcp>>;
  putMcp(mcp: BotMcp): Promise<BotsResult<BotMcp>>;
  removeMcp(botId: string, id: string): Promise<BotsResult<true>>;
  getLimits(botId: string): Promise<BotsResult<BotLimits>>;
  /** Sets who may use the bot and how much: its access, the listed numbers (replacing the list), its limits. */
  setAccess(botId: string, access: BotAccess, phones: string[], limits: BotLimits, now: Date): Promise<BotsResult<true>>;
  listAccess(botId: string): Promise<BotsResult<{ phone: string; userId: string | null }[]>>;
  /** Whether a person (by account, or by one of their numbers) is on a listed bot's list; links the account when found by number. */
  isAllowed(botId: string, userId: string, phones: string[]): Promise<BotsResult<boolean>>;
  setBlocked(botId: string, userId: string, blocked: boolean, now: Date): Promise<BotsResult<true>>;
  isBlocked(botId: string, userId: string): Promise<BotsResult<boolean>>;
  addReport(input: { id: string; botId: string; userId: string; reason: string; now: Date }): Promise<BotsResult<true>>;
  /** The AI settings of a bot, or the defaults when none are saved (up-bots BT-6). */
  getAi(botId: string): Promise<BotsResult<BotAi>>;
  putAiSettings(botId: string, settings: BotAiSettings, now: Date): Promise<BotsResult<BotAi>>;
  setAiKey(botId: string, key: { ciphertext: string; iv: string; last4: string } | null, now: Date): Promise<BotsResult<BotAi>>;
  setAiError(botId: string, error: string | null, now: Date): Promise<BotsResult<true>>;
  /** The chat between a person and a bot, made the first time (with a fresh random number). */
  ensureChat(botId: string, userId: string, chatNumber: number, now: Date): Promise<BotsResult<BotChatRow>>;
  getChat(botId: string, userId: string): Promise<BotsResult<BotChatRow>>;
  getChatByNumber(botId: string, chatNumber: number): Promise<BotsResult<BotChatRow>>;
  touchChat(botId: string, userId: string, lastText: string, lastFrom: "user" | "bot", now: Date): Promise<BotsResult<true>>;
  /** Clears the chat from the person's list; the row and its number stay. */
  hideChat(botId: string, userId: string): Promise<BotsResult<true>>;
  /** BT-10: pin, mute, archive or mark read. Not found if the person has no (visible) chat with the bot. */
  setChatState(botId: string, userId: string, patch: BotChatStatePatch, now: Date): Promise<BotsResult<BotChatRow>>;
  /** A person's bot chats, newest first, with their bots (deleted bots left out). */
  listChatsForUser(userId: string, limit: number): Promise<BotsResult<BotChatListEntry[]>>;
  createBot(input: CreateBotInput): Promise<BotsResult<Bot>>;
  getBot(id: string): Promise<BotsResult<Bot>>;
  getBotByUsername(usernameLower: string): Promise<BotsResult<Bot>>;
  getBotByTokenHash(tokenHash: string): Promise<BotsResult<Bot>>;
  countBotsByOwner(ownerUserId: string): Promise<BotsResult<number>>;
  listBotsByOwner(ownerUserId: string): Promise<BotsResult<Bot[]>>;
  searchBots(prefixLower: string, limit: number): Promise<BotsResult<Bot[]>>;
  updateBot(id: string, input: UpdateBotInput, now: Date): Promise<BotsResult<Bot>>;
  setToken(id: string, tokenHash: string, now: Date): Promise<BotsResult<Bot>>;
  /** Marks the bot deleted and frees its name; its commands go with it. */
  deleteBot(id: string, now: Date): Promise<BotsResult<Bot>>;
  setStatus(id: string, status: BotStatus, now: Date): Promise<BotsResult<Bot>>;
  /** The workspace whose owner suspended the bot (up-safety SF-2), or null: not suspended, or suspended by an operator. */
  workspaceSuspension(botId: string): Promise<BotsResult<{ orgId: string; suspendedBy: string; suspendedAt: string } | null>>;
  /** Suspends the bot and records which workspace's owner did it, together. */
  suspendForWorkspace(input: { botId: string; orgId: string; by: string; now: Date }): Promise<BotsResult<true>>;
  /** Lifts a suspension that workspace's owner made, and only that: false when there is none by that workspace. */
  liftWorkspaceSuspension(input: { botId: string; orgId: string; now: Date }): Promise<BotsResult<boolean>>;
  listCommands(botId: string): Promise<BotsResult<BotCommand[]>>;
  /** Replaces the whole menu, atomically. */
  replaceCommands(botId: string, commands: BotCommand[]): Promise<BotsResult<BotCommand[]>>;
  putPhoto(botId: string, photo: { type: string; data: string; version: string }, now: Date): Promise<BotsResult<Bot>>;
  getPhoto(botId: string): Promise<BotsResult<{ type: string; data: string; version: string }>>;
  deletePhoto(botId: string, now: Date): Promise<BotsResult<Bot>>;
}

const COLUMNS =
  "id, number, owner_user_id, username, display_name, about, description, kind, access, status, photo_type, photo_version, created_at, updated_at";

function mapBot(row: SqlRow): Bot {
  return {
    id: row.id as string,
    number: Number(row.number),
    ownerUserId: row.owner_user_id as string,
    username: row.username as string,
    displayName: row.display_name as string,
    about: (row.about as string) ?? "",
    description: (row.description as string) ?? "",
    kind: row.kind as BotKind,
    access: row.access as BotAccess,
    status: row.status as BotStatus,
    photo:
      typeof row.photo_type === "string" && typeof row.photo_version === "string"
        ? { type: row.photo_type, version: row.photo_version }
        : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapChat(row: SqlRow): BotChatRow {
  return {
    botId: row.bot_id as string,
    userId: row.user_id as string,
    chatNumber: Number(row.chat_number),
    startedAt: new Date(row.started_at as string),
    lastMessageAt: new Date(row.last_message_at as string),
    lastText: (row.last_text as string) ?? "",
    lastFrom: row.last_from === "bot" ? "bot" : "user",
    unread: Number(row.unread ?? 0),
    pinnedAt: row.pinned_at ? new Date(row.pinned_at as string) : null,
    mutedUntil: row.muted_until === "forever" ? "forever" : row.muted_until ? new Date(row.muted_until as string) : null,
    archived: Number(row.archived ?? 0) === 1,
  };
}

const CHAT_COLUMNS = "bot_id, user_id, chat_number, started_at, last_message_at, last_text, last_from, unread, pinned_at, muted_until, archived";

function internal(message: string): BotsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

const notFound: BotsResult<never> = { ok: false, error: { kind: "not_found" } };

function uniqueConflict(err: unknown): "username" | "number" | "token" | null {
  const text = String((err as Error)?.message ?? err);
  if (!/UNIQUE/i.test(text)) return null;
  if (/username/i.test(text)) return "username";
  if (/number/i.test(text)) return "number";
  return "token";
}

export function createBotsRepository(executor: SqlExecutor): BotsRepository {
  async function one(sql: string, params: unknown[], what: string): Promise<BotsResult<Bot>> {
    try {
      const result = await executor.execute(sql, params);
      if (result.rowCount === 0) return notFound;
      return { ok: true, value: mapBot(result.rows[0]!) };
    } catch {
      return internal(`Failed to ${what}`);
    }
  }

  function mapAi(botId: string, row: SqlRow | undefined): BotAi {
    if (!row) return { botId, ...DEFAULT_AI_SETTINGS, key: null, lastError: null, lastErrorAt: null, updatedAt: new Date(0) };
    return {
      botId,
      model: row.model as string,
      systemPrompt: row.system_prompt as string,
      greeting: row.greeting as string,
      knowledge: row.knowledge as string,
      memoryTurns: Number(row.memory_turns),
      effort: row.effort as AiEffort,
      key:
        typeof row.key_ciphertext === "string" && typeof row.key_iv === "string"
          ? { ciphertext: row.key_ciphertext, iv: row.key_iv, last4: (row.key_last4 as string) ?? "" }
          : null,
      lastError: (row.last_error as string | null) ?? null,
      lastErrorAt: row.last_error_at ? new Date(row.last_error_at as string) : null,
      updatedAt: new Date(row.updated_at as string),
    };
  }

  async function readAi(botId: string): Promise<BotsResult<BotAi>> {
    try {
      const result = await executor.execute(`SELECT * FROM bots_ai WHERE bot_id = $1`, [botId]);
      return { ok: true, value: mapAi(botId, result.rows[0]) };
    } catch {
      return internal("Failed to read AI settings");
    }
  }

  async function chat(sql: string, params: unknown[]): Promise<BotsResult<BotChatRow>> {
    try {
      const result = await executor.execute(sql, params);
      if (result.rowCount === 0) return notFound;
      return { ok: true, value: mapChat(result.rows[0]!) };
    } catch {
      return internal("Failed to read bot chat");
    }
  }

  function mapMcp(row: SqlRow): BotMcp {
    let allowed: string[] = [];
    try {
      const parsed = JSON.parse(row.allowed_tools as string) as unknown;
      if (Array.isArray(parsed)) allowed = parsed.filter((t): t is string => typeof t === "string");
    } catch {
      allowed = [];
    }
    return {
      id: row.id as string,
      botId: row.bot_id as string,
      name: row.name as string,
      url: row.url as string,
      preset: (row.preset as string | null) ?? null,
      auth:
        typeof row.auth_ciphertext === "string" && typeof row.auth_iv === "string"
          ? { ciphertext: row.auth_ciphertext, iv: row.auth_iv }
          : null,
      allowedTools: allowed,
      enabled: Number(row.enabled) === 1,
      createdAt: new Date(row.created_at as string),
      updatedAt: new Date(row.updated_at as string),
    };
  }

  const ERASE = "DELETE FROM";
  /**
   * A deleted bot (`b`) that is not fully erased yet: it still has chats to
   * clear, or it was deleted before HD-9, when deleting only freed the name
   * and left the rest (a retired bot's username is the word 'deleted').
   */
  const STILL_TO_ERASE = `(b.username <> 'deleted' OR EXISTS (SELECT 1 FROM bots_chats c WHERE c.bot_id = b.id))`;
  /** Every table about a bot but bots_bots (its number stays) and bots_chats (the work list for clearing chats). */
  const RETIRED_WITH_THE_BOT = ["bots_commands", "bots_ai", "bots_mcp", "bots_access", "bots_limits", "bots_blocks", "bots_reports"];

  /**
   * The record of a workspace owner's suspension goes with the bot (up-safety
   * SF-2), in a step of its own before the batch that retires it: the table
   * came with the same release as this code, and a Worker can deploy minutes
   * before its migration is applied. With no table there is no record to
   * delete, and deleting a bot must not fail for it. If the batch after it
   * fails, the bot stays as it was but for this record; a suspension without
   * one is lifted by the operators only, which is the safe side.
   */
  async function dropSuspensionRecord(botId: string): Promise<void> {
    try {
      await executor.execute(`${ERASE} bots_workspace_suspensions WHERE bot_id = $1`, [botId]);
    } catch (error) {
      if (!isMissingTable(error, "bots_workspace_suspensions")) throw error;
    }
  }

  return {
    async personalFootprint(userId, chatsLimit) {
      try {
        const chats = await executor.execute(`SELECT bot_id FROM bots_chats WHERE user_id = $1 ORDER BY bot_id LIMIT $2`, [userId, chatsLimit]);
        // Deleted ones too: a retired bot keeps its chat list until every chat is cleared.
        const owned = await executor.execute(`SELECT b.id FROM bots_bots b WHERE b.owner_user_id = $1 AND (b.status <> 'deleted' OR ${STILL_TO_ERASE}) ORDER BY b.id`, [userId]);
        return { ok: true, value: { chatsWith: chats.rows.map((r) => r.bot_id as string), owned: owned.rows.map((r) => r.id as string) } };
      } catch {
        return internal("Failed to read a person's bots");
      }
    },

    async retireBot(botId, now) {
      try {
        await dropSuspensionRecord(botId);
        await executeBatch(executor, [
          ...RETIRED_WITH_THE_BOT.map((table) => ({
            text: `${ERASE} ${table} WHERE bot_id = $1`,
            params: [botId],
          })),
          {
            // The row stays so the bot's number is never reused; nothing in it says who or what it was.
            text: `UPDATE bots_bots
                   SET status = 'deleted', username = 'deleted', username_lower = 'deleted:' || id, display_name = 'Deleted bot',
                       about = '', description = '', token_hash = 'deleted:' || id,
                       photo_type = NULL, photo_data = NULL, photo_version = NULL, updated_at = $2
                   WHERE id = $1`,
            params: [botId, now.toISOString()],
          },
        ]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to erase a bot");
      }
    },

    async chatUsers(botId, limit) {
      try {
        const users = await executor.execute(`SELECT user_id FROM bots_chats WHERE bot_id = $1 ORDER BY user_id LIMIT $2`, [botId, limit]);
        return { ok: true, value: users.rows.map((u) => u.user_id as string) };
      } catch {
        return internal("Failed to read a bot's chats");
      }
    },

    async forgetChats(botId, userIds) {
      if (userIds.length === 0) return { ok: true, value: true };
      try {
        // One JSON parameter, however many people: D1 binds at most 100.
        await executor.execute(`${ERASE} bots_chats WHERE bot_id = $1 AND user_id IN (SELECT value FROM json_each($2))`, [botId, JSON.stringify(userIds)]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to forget a bot's chats");
      }
    },

    async pendingErasures(limit) {
      try {
        const bots = await executor.execute(
          `SELECT b.id FROM bots_bots b
           WHERE b.status = 'deleted' AND ${STILL_TO_ERASE}
           ORDER BY b.updated_at LIMIT $1`,
          [limit],
        );
        return { ok: true, value: bots.rows.map((r) => r.id as string) };
      } catch {
        return internal("Failed to read retired bots");
      }
    },

    async erasePersonRows(userId) {
      try {
        await executeBatch(
          executor,
          ["bots_chats", "bots_blocks", "bots_reports", "bots_access"].map((table) => ({ text: `${ERASE} ${table} WHERE user_id = $1`, params: [userId] })),
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to erase a person's bot rows");
      }
    },

    async listMcp(botId) {
      try {
        const result = await executor.execute(`SELECT * FROM bots_mcp WHERE bot_id = $1 ORDER BY created_at ASC`, [botId]);
        return { ok: true, value: result.rows.map(mapMcp) };
      } catch {
        return internal("Failed to list MCP connections");
      }
    },

    async getMcp(botId, id) {
      try {
        const result = await executor.execute(`SELECT * FROM bots_mcp WHERE bot_id = $1 AND id = $2`, [botId, id]);
        return result.rowCount ? { ok: true, value: mapMcp(result.rows[0]!) } : notFound;
      } catch {
        return internal("Failed to read the MCP connection");
      }
    },

    async putMcp(mcp) {
      try {
        const result = await executor.execute(
          `INSERT INTO bots_mcp (id, bot_id, name, url, preset, auth_ciphertext, auth_iv, allowed_tools, enabled, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, url = excluded.url, preset = excluded.preset,
             auth_ciphertext = excluded.auth_ciphertext, auth_iv = excluded.auth_iv, allowed_tools = excluded.allowed_tools,
             enabled = excluded.enabled, updated_at = excluded.updated_at
           RETURNING *`,
          [
            mcp.id,
            mcp.botId,
            mcp.name,
            mcp.url,
            mcp.preset,
            mcp.auth?.ciphertext ?? null,
            mcp.auth?.iv ?? null,
            JSON.stringify(mcp.allowedTools),
            mcp.enabled ? 1 : 0,
            mcp.createdAt.toISOString(),
            mcp.updatedAt.toISOString(),
          ],
        );
        return { ok: true, value: mapMcp(result.rows[0]!) };
      } catch (err) {
        if (/UNIQUE/i.test(String((err as Error)?.message ?? err))) return { ok: false, error: { kind: "conflict", on: "username" } };
        return internal("Failed to save the MCP connection");
      }
    },

    async removeMcp(botId, id) {
      try {
        await executor.execute(`${ERASE} bots_mcp WHERE bot_id = $1 AND id = $2`, [botId, id]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to remove the MCP connection");
      }
    },

    async getLimits(botId) {
      try {
        const result = await executor.execute(`SELECT per_minute, per_day FROM bots_limits WHERE bot_id = $1`, [botId]);
        const row = result.rows[0];
        return { ok: true, value: row ? { perMinute: Number(row.per_minute), perDay: Number(row.per_day) } : DEFAULT_BOT_LIMITS };
      } catch {
        return internal("Failed to read limits");
      }
    },

    async setAccess(botId, access, phones, limits, now) {
      try {
        // The list travels as one JSON parameter, however long: D1 binds at
        // most 100, and an access list can hold more numbers than that.
        const list = JSON.stringify(phones);
        await executeBatch(executor, [
          { text: `UPDATE bots_bots SET access = $2, updated_at = $3 WHERE id = $1`, params: [botId, access, now.toISOString()] },
          {
            text: `INSERT INTO bots_limits (bot_id, per_minute, per_day) VALUES ($1, $2, $3)
                   ON CONFLICT (bot_id) DO UPDATE SET per_minute = excluded.per_minute, per_day = excluded.per_day`,
            params: [botId, limits.perMinute, limits.perDay],
          },
          { text: `${ERASE} bots_access WHERE bot_id = $1 AND phone_e164 NOT IN (SELECT value FROM json_each($2))`, params: [botId, list] },
          {
            text: `INSERT INTO bots_access (bot_id, phone_e164, created_at)
                   SELECT $1, j.value, $3 FROM json_each($2) AS j WHERE true
                   ON CONFLICT (bot_id, phone_e164) DO NOTHING`,
            params: [botId, list, now.toISOString()],
          },
        ]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to set access");
      }
    },

    async listAccess(botId) {
      try {
        const result = await executor.execute(
          `SELECT phone_e164, user_id FROM bots_access WHERE bot_id = $1 ORDER BY created_at ASC, phone_e164 ASC`,
          [botId],
        );
        return { ok: true, value: result.rows.map((r) => ({ phone: r.phone_e164 as string, userId: (r.user_id as string | null) ?? null })) };
      } catch {
        return internal("Failed to list access");
      }
    },

    async isAllowed(botId, userId, phones) {
      try {
        const byUser = await executor.execute(`SELECT 1 AS yes FROM bots_access WHERE bot_id = $1 AND user_id = $2 LIMIT 1`, [botId, userId]);
        if (byUser.rowCount) return { ok: true, value: true };
        for (const phone of phones) {
          const linked = await executor.execute(
            `UPDATE bots_access SET user_id = $3 WHERE bot_id = $1 AND phone_e164 = $2 RETURNING phone_e164`,
            [botId, phone, userId],
          );
          if (linked.rowCount) return { ok: true, value: true };
        }
        return { ok: true, value: false };
      } catch {
        return internal("Failed to check access");
      }
    },

    async setBlocked(botId, userId, blocked, now) {
      try {
        if (blocked) {
          await executor.execute(
            `INSERT INTO bots_blocks (bot_id, user_id, created_at) VALUES ($1, $2, $3) ON CONFLICT (bot_id, user_id) DO NOTHING`,
            [botId, userId, now.toISOString()],
          );
        } else {
          await executor.execute(`${ERASE} bots_blocks WHERE bot_id = $1 AND user_id = $2`, [botId, userId]);
        }
        return { ok: true, value: true };
      } catch {
        return internal("Failed to set the block");
      }
    },

    async isBlocked(botId, userId) {
      try {
        const result = await executor.execute(`SELECT 1 AS yes FROM bots_blocks WHERE bot_id = $1 AND user_id = $2`, [botId, userId]);
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to read the block");
      }
    },

    async addReport(input) {
      try {
        await executor.execute(
          `INSERT INTO bots_reports (id, bot_id, user_id, reason, created_at) VALUES ($1, $2, $3, $4, $5)`,
          [input.id, input.botId, input.userId, input.reason, input.now.toISOString()],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to save the report");
      }
    },

    getAi: readAi,

    async putAiSettings(botId, settings, now) {
      try {
        await executor.execute(
          `INSERT INTO bots_ai (bot_id, model, system_prompt, greeting, knowledge, memory_turns, effort, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (bot_id) DO UPDATE SET model = excluded.model, system_prompt = excluded.system_prompt,
             greeting = excluded.greeting, knowledge = excluded.knowledge, memory_turns = excluded.memory_turns,
             effort = excluded.effort, updated_at = excluded.updated_at`,
          [botId, settings.model, settings.systemPrompt, settings.greeting, settings.knowledge, settings.memoryTurns, settings.effort, now.toISOString()],
        );
      } catch {
        return internal("Failed to save AI settings");
      }
      return readAi(botId);
    },

    async setAiKey(botId, key, now) {
      try {
        await executor.execute(
          `INSERT INTO bots_ai (bot_id, key_ciphertext, key_iv, key_last4, updated_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (bot_id) DO UPDATE SET key_ciphertext = excluded.key_ciphertext, key_iv = excluded.key_iv,
             key_last4 = excluded.key_last4, last_error = NULL, last_error_at = NULL, updated_at = excluded.updated_at`,
          [botId, key?.ciphertext ?? null, key?.iv ?? null, key?.last4 ?? null, now.toISOString()],
        );
      } catch {
        return internal("Failed to save the API key");
      }
      return readAi(botId);
    },

    async setAiError(botId, error, now) {
      try {
        await executor.execute(
          `UPDATE bots_ai SET last_error = $2, last_error_at = $3 WHERE bot_id = $1`,
          [botId, error, error ? now.toISOString() : null],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to record the AI error");
      }
    },

    async ensureChat(botId, userId, chatNumber, now) {
      try {
        // Made once: a second call (or a race) keeps the first number.
        await executor.execute(
          `INSERT INTO bots_chats (bot_id, user_id, chat_number, started_at, last_message_at)
           VALUES ($1, $2, $3, $4, $4)
           ON CONFLICT (bot_id, user_id) DO NOTHING`,
          [botId, userId, chatNumber, now.toISOString()],
        );
      } catch (err) {
        // The number collided with another person's: the caller picks another.
        if (/UNIQUE/i.test(String((err as Error)?.message ?? err))) return { ok: false, error: { kind: "conflict", on: "number" } };
        return internal("Failed to start bot chat");
      }
      return chat(`SELECT ${CHAT_COLUMNS} FROM bots_chats WHERE bot_id = $1 AND user_id = $2`, [botId, userId]);
    },

    getChat: (botId, userId) =>
      chat(`SELECT ${CHAT_COLUMNS} FROM bots_chats WHERE bot_id = $1 AND user_id = $2`, [botId, userId]),

    getChatByNumber: (botId, chatNumber) =>
      chat(`SELECT ${CHAT_COLUMNS} FROM bots_chats WHERE bot_id = $1 AND chat_number = $2`, [botId, chatNumber]),

    async touchChat(botId, userId, lastText, lastFrom, now) {
      try {
        await executor.execute(
          // BT-10: the bot's message is one more unread; the person writing has read the chat.
          `UPDATE bots_chats SET last_message_at = $3, last_text = $4, last_from = $5, hidden = 0,
                  unread = CASE WHEN $5 = 'bot' THEN unread + 1 ELSE 0 END
           WHERE bot_id = $1 AND user_id = $2`,
          [botId, userId, now.toISOString(), lastText.slice(0, 200), lastFrom],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to update bot chat");
      }
    },

    async hideChat(botId, userId) {
      try {
        await executor.execute(
          // Cleared: its place in the list goes with it (BT-10).
          `UPDATE bots_chats SET hidden = 1, last_text = '', unread = 0, pinned_at = NULL, muted_until = NULL, archived = 0 WHERE bot_id = $1 AND user_id = $2`,
          [botId, userId],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to delete bot chat");
      }
    },

    async setChatState(botId, userId, patch, now) {
      const sets: string[] = [];
      const values: unknown[] = [botId, userId];
      const set = (column: string, value: unknown) => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };
      if (patch.pinned !== undefined) set("pinned_at", patch.pinned ? now.toISOString() : null);
      if (patch.mutedUntil !== undefined) set("muted_until", patch.mutedUntil instanceof Date ? patch.mutedUntil.toISOString() : patch.mutedUntil);
      if (patch.archived !== undefined) set("archived", patch.archived ? 1 : 0);
      if (patch.read === true) sets.push("unread = 0");
      if (patch.read === false) sets.push("unread = MAX(unread, 1)");
      try {
        if (sets.length > 0) {
          await executor.execute(`UPDATE bots_chats SET ${sets.join(", ")} WHERE bot_id = $1 AND user_id = $2 AND hidden = 0`, values);
        }
      } catch {
        return internal("Failed to update bot chat");
      }
      return chat(`SELECT ${CHAT_COLUMNS} FROM bots_chats WHERE bot_id = $1 AND user_id = $2 AND hidden = 0`, [botId, userId]);
    },

    async listChatsForUser(userId, limit) {
      try {
        const result = await executor.execute(
          `SELECT c.bot_id, c.user_id, c.chat_number, c.started_at, c.last_message_at, c.last_text, c.last_from,
                  c.unread, c.pinned_at, c.muted_until, c.archived,
                  ${COLUMNS.split(", ").map((col) => `b.${col} AS b_${col}`).join(", ")}
           FROM bots_chats c INNER JOIN bots_bots b ON b.id = c.bot_id
           WHERE c.user_id = $1 AND c.hidden = 0 AND b.status <> 'deleted'
           ORDER BY c.last_message_at DESC LIMIT $2`,
          [userId, limit],
        );
        return {
          ok: true,
          value: result.rows.map((row) => {
            const bot: SqlRow = {};
            for (const col of COLUMNS.split(", ")) bot[col] = row[`b_${col}`];
            return { ...mapChat(row), bot: mapBot(bot) };
          }),
        };
      } catch {
        return internal("Failed to list bot chats");
      }
    },

    async createBot(input) {
      try {
        const result = await executor.execute(
          `INSERT INTO bots_bots (id, number, owner_user_id, username, username_lower, display_name, kind, token_hash, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
           RETURNING ${COLUMNS}`,
          [
            input.id,
            input.number,
            input.ownerUserId,
            input.username,
            input.username.toLowerCase(),
            input.displayName,
            input.kind,
            input.tokenHash,
            input.now.toISOString(),
          ],
        );
        return { ok: true, value: mapBot(result.rows[0]!) };
      } catch (err) {
        const on = uniqueConflict(err);
        if (on) return { ok: false, error: { kind: "conflict", on } };
        return internal("Failed to create bot");
      }
    },

    getBot: (id) => one(`SELECT ${COLUMNS} FROM bots_bots WHERE id = $1 AND status <> 'deleted'`, [id], "get bot"),

    getBotByUsername: (usernameLower) =>
      one(`SELECT ${COLUMNS} FROM bots_bots WHERE username_lower = $1 AND status <> 'deleted'`, [usernameLower], "get bot"),

    getBotByTokenHash: (tokenHash) =>
      one(`SELECT ${COLUMNS} FROM bots_bots WHERE token_hash = $1 AND status <> 'deleted'`, [tokenHash], "get bot"),

    async countBotsByOwner(ownerUserId) {
      try {
        const result = await executor.execute(
          `SELECT COUNT(*) AS n FROM bots_bots WHERE owner_user_id = $1 AND status <> 'deleted'`,
          [ownerUserId],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to count bots");
      }
    },

    async listBotsByOwner(ownerUserId) {
      try {
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM bots_bots WHERE owner_user_id = $1 AND status <> 'deleted' ORDER BY created_at ASC`,
          [ownerUserId],
        );
        return { ok: true, value: result.rows.map(mapBot) };
      } catch {
        return internal("Failed to list bots");
      }
    },

    async searchBots(prefixLower, limit) {
      try {
        // A prefix range on the unique index: no LIKE, so no wildcard in the
        // search text can widen it.
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM bots_bots
           WHERE username_lower >= $1 AND username_lower < $2 AND status = 'active'
           ORDER BY username_lower ASC LIMIT $3`,
          [prefixLower, `${prefixLower}￿`, limit],
        );
        return { ok: true, value: result.rows.map(mapBot) };
      } catch {
        return internal("Failed to search bots");
      }
    },

    async updateBot(id, input, now) {
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [column, value] of [
        ["display_name", input.displayName],
        ["about", input.about],
        ["description", input.description],
      ] as const) {
        if (value === undefined) continue;
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      }
      params.push(now.toISOString());
      sets.push(`updated_at = $${params.length}`);
      return one(
        `UPDATE bots_bots SET ${sets.join(", ")} WHERE id = $1 AND status <> 'deleted' RETURNING ${COLUMNS}`,
        params,
        "update bot",
      );
    },

    setToken: (id, tokenHash, now) =>
      one(
        `UPDATE bots_bots SET token_hash = $2, updated_at = $3 WHERE id = $1 AND status <> 'deleted' RETURNING ${COLUMNS}`,
        [id, tokenHash, now.toISOString()],
        "rotate token",
      ),

    async deleteBot(id, now) {
      try {
        // The bot is retired in the same batch that marks it deleted: its
        // commands, persona, knowledge, wrapped keys and tokens, access list,
        // limits, blocks and reports go with it, the name is freed and the
        // token can never match again. The row stays so a bot's number is
        // never reused, and its chat list stays until each chat is cleared.
        await dropSuspensionRecord(id);
        const results = await executeBatch(executor, [
          {
            text: `SELECT ${COLUMNS} FROM bots_bots WHERE id = $1 AND status <> 'deleted'`,
            params: [id],
          },
          ...RETIRED_WITH_THE_BOT.map((table) => ({
            text: `${ERASE} ${table} WHERE bot_id = $1 AND EXISTS (SELECT 1 FROM bots_bots b WHERE b.id = $1 AND b.status <> 'deleted')`,
            params: [id],
          })),
          {
            text: `UPDATE bots_bots
                   SET status = 'deleted', username = 'deleted', username_lower = 'deleted:' || id, display_name = 'Deleted bot',
                       about = '', description = '', token_hash = 'deleted:' || id,
                       photo_type = NULL, photo_data = NULL, photo_version = NULL, updated_at = $2
                   WHERE id = $1 AND status <> 'deleted'
                   RETURNING id`,
            params: [id, now.toISOString()],
          },
        ]);
        const before = results[0]?.rows[0];
        const marked = results[results.length - 1]?.rows[0];
        return before && marked ? { ok: true, value: mapBot(before) } : notFound;
      } catch {
        return internal("Failed to delete bot");
      }
    },

    async workspaceSuspension(botId) {
      try {
        const result = await executor.execute(`SELECT org_id, suspended_by, suspended_at FROM bots_workspace_suspensions WHERE bot_id = $1`, [botId]);
        const row = result.rows[0];
        return {
          ok: true,
          value: row ? { orgId: row.org_id as string, suspendedBy: row.suspended_by as string, suspendedAt: row.suspended_at as string } : null,
        };
      } catch {
        return internal("Failed to read the suspension");
      }
    },
    async suspendForWorkspace(input) {
      try {
        const at = input.now.toISOString();
        await executeBatch(executor, [
          { text: `UPDATE bots_bots SET status = 'suspended', updated_at = $2 WHERE id = $1 AND status = 'active'`, params: [input.botId, at] },
          {
            text: `INSERT INTO bots_workspace_suspensions (bot_id, org_id, suspended_by, suspended_at) VALUES ($1, $2, $3, $4) ON CONFLICT (bot_id) DO NOTHING`,
            params: [input.botId, input.orgId, input.by, at],
          },
        ]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to suspend the bot");
      }
    },
    async liftWorkspaceSuspension(input) {
      try {
        const removed = await executor.execute(`DELETE FROM bots_workspace_suspensions WHERE bot_id = $1 AND org_id = $2 RETURNING bot_id`, [
          input.botId,
          input.orgId,
        ]);
        if (removed.rowCount === 0) return { ok: true, value: false };
        await executor.execute(`UPDATE bots_bots SET status = 'active', updated_at = $2 WHERE id = $1 AND status = 'suspended'`, [
          input.botId,
          input.now.toISOString(),
        ]);
        return { ok: true, value: true };
      } catch {
        return internal("Failed to lift the suspension");
      }
    },
    setStatus: (id, status, now) =>
      one(
        `UPDATE bots_bots SET status = $2, updated_at = $3 WHERE id = $1 AND status <> 'deleted' RETURNING ${COLUMNS}`,
        [id, status, now.toISOString()],
        "set bot status",
      ),

    async listCommands(botId) {
      try {
        const result = await executor.execute(
          `SELECT command, description FROM bots_commands WHERE bot_id = $1 ORDER BY position ASC`,
          [botId],
        );
        return {
          ok: true,
          value: result.rows.map((r) => ({ command: r.command as string, description: r.description as string })),
        };
      } catch {
        return internal("Failed to list commands");
      }
    },

    async replaceCommands(botId, commands) {
      try {
        await executeBatch(executor, [
          { text: `DELETE FROM bots_commands WHERE bot_id = $1`, params: [botId] },
          ...commands.map((c, position) => ({
            text: `INSERT INTO bots_commands (bot_id, command, description, position) VALUES ($1, $2, $3, $4)`,
            params: [botId, c.command, c.description, position],
          })),
        ]);
        return { ok: true, value: commands };
      } catch {
        return internal("Failed to set commands");
      }
    },

    putPhoto: (botId, photo, now) =>
      one(
        `UPDATE bots_bots SET photo_type = $2, photo_data = $3, photo_version = $4, updated_at = $5
         WHERE id = $1 AND status <> 'deleted' RETURNING ${COLUMNS}`,
        [botId, photo.type, photo.data, photo.version, now.toISOString()],
        "set photo",
      ),

    async getPhoto(botId) {
      try {
        const result = await executor.execute(
          `SELECT photo_type, photo_data, photo_version FROM bots_bots WHERE id = $1 AND status = 'active' AND photo_data IS NOT NULL`,
          [botId],
        );
        const row = result.rows[0];
        if (!row) return notFound;
        return {
          ok: true,
          value: { type: row.photo_type as string, data: row.photo_data as string, version: row.photo_version as string },
        };
      } catch {
        return internal("Failed to get photo");
      }
    },

    deletePhoto: (botId, now) =>
      one(
        `UPDATE bots_bots SET photo_type = NULL, photo_data = NULL, photo_version = NULL, updated_at = $2
         WHERE id = $1 AND status <> 'deleted' RETURNING ${COLUMNS}`,
        [botId, now.toISOString()],
        "remove photo",
      ),
  };
}
