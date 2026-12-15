import type { SqlExecutor, SqlRow } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";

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

export interface BotsRepository {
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

  return {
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
        // The name is freed and the token can never match again; the row
        // stays so a bot's number is never reused.
        const results = await executeBatch(executor, [
          { text: `DELETE FROM bots_commands WHERE bot_id = $1`, params: [id] },
          {
            text: `UPDATE bots_bots
                   SET status = 'deleted', username_lower = 'deleted:' || id, token_hash = 'deleted:' || id,
                       photo_type = NULL, photo_data = NULL, photo_version = NULL, updated_at = $2
                   WHERE id = $1 AND status <> 'deleted'
                   RETURNING ${COLUMNS}`,
            params: [id, now.toISOString()],
          },
        ]);
        const row = results[1]?.rows[0];
        return row ? { ok: true, value: mapBot(row) } : notFound;
      } catch {
        return internal("Failed to delete bot");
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
