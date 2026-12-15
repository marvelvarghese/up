// The bots worker's Durable Objects (up-bots BT-3).
//
// BotChat: one per person and bot (`<bot uuid>:<user id>`). The chat's
// messages, numbered from 1 as Telegram numbers them, the newest 1,000 kept.
// A poll with `wait` is held until a newer message arrives or the wait ends.
//
// BotInbox: one per bot. The bot's pending updates (a person's message, a
// button press), numbered by `update_id`, kept 24 hours. The Bot API (BT-4)
// reads them with getUpdates or pushes them to a webhook.
//
// Both keep their state in the object's SQLite storage only, so either can be
// evicted between any two requests; the poll waiters are the one thing held
// in memory, and losing them only ends a poll early.

import { BOT_CHAT_LIMITS, type BotButton, type BotChatMessage } from "@saas/contracts/bots";

interface SqlCursor {
  toArray(): Record<string, unknown>[];
}
export interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): SqlCursor;
}
export interface ObjectState {
  storage: { sql: SqlStorage };
}

export const CHAT_ORIGIN = "https://bot-chat.internal";
export const INBOX_ORIGIN = "https://bot-inbox.internal";

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function rowToMessage(row: Record<string, unknown>): BotChatMessage {
  const message: BotChatMessage = {
    id: Number(row.seq),
    from: row.sender === "bot" ? "bot" : "user",
    text: row.text as string,
    createdAt: new Date(Number(row.created_at)).toISOString(),
  };
  if (typeof row.buttons === "string" && row.buttons) message.buttons = JSON.parse(row.buttons) as BotButton[][];
  if (row.reply_to !== null && row.reply_to !== undefined) message.replyTo = Number(row.reply_to);
  if (row.edited_at !== null && row.edited_at !== undefined) message.editedAt = new Date(Number(row.edited_at)).toISOString();
  return message;
}

export class BotChat {
  private readonly sql: SqlStorage;
  /** Polls waiting for a message newer than `after`. */
  private readonly waiters = new Set<{ after: number; wake: () => void }>();

  constructor(state: ObjectState, _env?: unknown) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      sender TEXT NOT NULL,
      text TEXT NOT NULL,
      buttons TEXT,
      reply_to INTEGER,
      created_at INTEGER NOT NULL,
      edited_at INTEGER
    )`);
  }

  private latest(): number {
    const row = this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS latest FROM messages").toArray()[0];
    return Number(row?.latest ?? 0);
  }

  private wakeAll(): void {
    for (const waiter of this.waiters) waiter.wake();
    this.waiters.clear();
  }

  private page(after: number | null, before: number | null, limit: number): BotChatMessage[] {
    if (after !== null) {
      return this.sql
        .exec("SELECT * FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT ?", after, limit)
        .toArray()
        .map(rowToMessage);
    }
    const rows = this.sql
      .exec(
        "SELECT * FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?",
        before ?? Number.MAX_SAFE_INTEGER,
        limit,
      )
      .toArray();
    return rows.reverse().map(rowToMessage);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();

    if (url.pathname === "/append" && request.method === "POST") {
      const body = (await request.json()) as { sender: "user" | "bot"; text: string; buttons?: BotButton[][]; replyTo?: number };
      const row = this.sql
        .exec(
          "INSERT INTO messages (sender, text, buttons, reply_to, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *",
          body.sender,
          body.text,
          body.buttons ? JSON.stringify(body.buttons) : null,
          body.replyTo ?? null,
          now,
        )
        .toArray()[0]!;
      // The newest 1,000 only.
      this.sql.exec("DELETE FROM messages WHERE seq <= ?", Number(row.seq) - BOT_CHAT_LIMITS.keep);
      this.wakeAll();
      return json({ message: rowToMessage(row) });
    }

    if (url.pathname === "/messages" && request.method === "GET") {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? BOT_CHAT_LIMITS.page) || 1, 1), 100);
      const afterParam = url.searchParams.get("after");
      const beforeParam = url.searchParams.get("before");
      const after = afterParam !== null ? Math.max(0, Number(afterParam) || 0) : null;
      const before = beforeParam !== null ? Number(beforeParam) || null : null;
      const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), BOT_CHAT_LIMITS.waitMaxSeconds);
      let messages = this.page(after, before, limit);
      if (after !== null && messages.length === 0 && wait > 0) {
        await new Promise<void>((resolve) => {
          const waiter = { after, wake: () => resolve() };
          this.waiters.add(waiter);
          setTimeout(() => {
            this.waiters.delete(waiter);
            resolve();
          }, wait * 1000);
        });
        messages = this.page(after, null, limit);
      }
      return json({ messages, latest: this.latest() });
    }

    if (url.pathname === "/get" && request.method === "GET") {
      const row = this.sql.exec("SELECT * FROM messages WHERE seq = ?", Number(url.searchParams.get("id"))).toArray()[0];
      return row ? json({ message: rowToMessage(row) }) : json({ error: "not_found" }, 404);
    }

    if (url.pathname === "/edit" && request.method === "POST") {
      const body = (await request.json()) as { id: number; text?: string; buttons?: BotButton[][] | null };
      const current = this.sql.exec("SELECT * FROM messages WHERE seq = ? AND sender = 'bot'", body.id).toArray()[0];
      if (!current) return json({ error: "not_found" }, 404);
      const row = this.sql
        .exec(
          "UPDATE messages SET text = ?, buttons = ?, edited_at = ? WHERE seq = ? RETURNING *",
          body.text ?? (current.text as string),
          body.buttons === undefined ? (current.buttons ?? null) : body.buttons ? JSON.stringify(body.buttons) : null,
          now,
          body.id,
        )
        .toArray()[0]!;
      this.wakeAll();
      return json({ message: rowToMessage(row) });
    }

    if (url.pathname === "/delete" && request.method === "POST") {
      const body = (await request.json()) as { id: number };
      const deleted = this.sql.exec("DELETE FROM messages WHERE seq = ? AND sender = 'bot' RETURNING seq", body.id).toArray();
      this.wakeAll();
      return json({ deleted: deleted.length > 0 }, deleted.length > 0 ? 200 : 404);
    }

    if (url.pathname === "/clear" && request.method === "POST") {
      // The numbering carries on (AUTOINCREMENT), so a cleared chat never reuses an id.
      this.sql.exec("DELETE FROM messages");
      this.wakeAll();
      return json({ cleared: true });
    }

    return json({ error: "not_found" }, 404);
  }
}

/** How long a bot's undelivered updates are kept, as Telegram keeps them. */
export const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;
export const UPDATES_MAX = 10_000;

export class BotInbox {
  private readonly sql: SqlStorage;
  private readonly waiters = new Set<() => void>();

  constructor(state: ObjectState, _env?: unknown) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
  }

  /** Drops what is too old, or beyond the newest 10,000. */
  private prune(now: number): void {
    this.sql.exec("DELETE FROM updates WHERE created_at < ?", now - UPDATE_TTL_MS);
    this.sql.exec(
      "DELETE FROM updates WHERE update_id <= (SELECT COALESCE(MAX(update_id), 0) FROM updates) - ?",
      UPDATES_MAX,
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();

    if (url.pathname === "/push" && request.method === "POST") {
      const body = (await request.json()) as { update: Record<string, unknown> };
      const row = this.sql
        .exec("INSERT INTO updates (payload, created_at) VALUES ('{}', ?) RETURNING update_id", now)
        .toArray()[0]!;
      const updateId = Number(row.update_id);
      this.sql.exec("UPDATE updates SET payload = ? WHERE update_id = ?", JSON.stringify({ update_id: updateId, ...body.update }), updateId);
      this.prune(now);
      for (const wake of this.waiters) wake();
      this.waiters.clear();
      return json({ updateId });
    }

    // getUpdates' storage half (used by BT-4): every update with an id at or
    // above `offset`; asking with an offset confirms everything below it.
    if (url.pathname === "/updates" && request.method === "GET") {
      const offset = Number(url.searchParams.get("offset") ?? 0) || 0;
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 100) || 100, 1), 100);
      const wait = Math.min(Math.max(Number(url.searchParams.get("timeout") ?? 0) || 0, 0), 50);
      if (offset > 0) this.sql.exec("DELETE FROM updates WHERE update_id < ?", offset);
      this.prune(now);
      const read = () =>
        this.sql
          .exec("SELECT payload FROM updates WHERE update_id >= ? ORDER BY update_id ASC LIMIT ?", offset, limit)
          .toArray()
          .map((r) => JSON.parse(r.payload as string) as Record<string, unknown>);
      let updates = read();
      if (updates.length === 0 && wait > 0) {
        await new Promise<void>((resolve) => {
          const wake = () => resolve();
          this.waiters.add(wake);
          setTimeout(() => {
            this.waiters.delete(wake);
            resolve();
          }, wait * 1000);
        });
        updates = read();
      }
      return json({ updates });
    }

    if (url.pathname === "/clear" && request.method === "POST") {
      this.sql.exec("DELETE FROM updates");
      return json({ cleared: true });
    }

    return json({ error: "not_found" }, 404);
  }
}
