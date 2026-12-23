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

import { BOT_CHAT_LIMITS, type BotButton, type BotChatMessage, type BotChatSignal } from "@saas/contracts/bots";

interface SqlCursor {
  toArray(): Record<string, unknown>[];
}
export interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): SqlCursor;
}
export interface ObjectState {
  storage: {
    sql: SqlStorage;
    setAlarm?(at: number): void | Promise<void>;
    getAlarm?(): number | null | Promise<number | null>;
    deleteAlarm?(): void | Promise<void>;
  };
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
  if (Number(row.deleted ?? 0) === 1) message.deleted = true;
  return message;
}

export class BotChat {
  private readonly sql: SqlStorage;
  /** Polls waiting for a message newer than `after`. */
  private readonly waiters = new Set<{ after: number | null; wake: () => void }>();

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
    // Every change (a message, an edit, a delete) bumps the chat's revision,
    // so a poll with `since` sees edits and deletes as well as new messages
    // (BT-6: an AI reply grows by edits). Added to chats made before it.
    for (const column of ["rev INTEGER NOT NULL DEFAULT 0", "deleted INTEGER NOT NULL DEFAULT 0"]) {
      try {
        this.sql.exec(`ALTER TABLE messages ADD COLUMN ${column}`);
      } catch {
        /* already there */
      }
    }
  }

  /**
   * Signals (BT-9): "typing…" and answers to button presses, for the person's
   * screen. Short-lived rows, numbered so a poll can ask for those after the
   * last it saw; the newest row is always kept so the numbering never goes back.
   */
  private signalTable(): void {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS signals (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      alert INTEGER NOT NULL DEFAULT 0,
      key TEXT UNIQUE,
      until INTEGER NOT NULL
    )`);
  }

  /** Drops signals whose time has passed. The newest row stays for its number only, emptied of its text. */
  private pruneSignals(now: number, all = false): void {
    this.signalTable();
    if (all) this.sql.exec("UPDATE signals SET until = ? WHERE until > ?", now, now);
    this.sql.exec("DELETE FROM signals WHERE until <= ? AND seq < (SELECT MAX(seq) FROM signals)", now);
    this.sql.exec("UPDATE signals SET text = '', key = NULL WHERE until <= ?", now);
  }

  private addSignal(kind: "typing" | "answer", until: number, now: number, text = "", alert = false, key: string | null = null): boolean {
    this.pruneSignals(now);
    if (key !== null && this.sql.exec("SELECT 1 FROM signals WHERE key = ?", key).toArray().length > 0) return false;
    this.sql.exec("INSERT INTO signals (kind, text, alert, key, until) VALUES (?, ?, ?, ?, ?)", kind, text, alert ? 1 : 0, key, until);
    this.wakeAll();
    return true;
  }

  /** `after` null: a first look, which gets only whether the bot is typing now (old answers are not replayed). */
  private signals(after: number | null, now: number): { signal: number; signals: BotChatSignal[] } {
    this.pruneSignals(now);
    const signal = Number(this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS latest FROM signals").toArray()[0]?.latest ?? 0);
    const rows =
      after === null
        ? this.sql.exec("SELECT * FROM signals WHERE kind = 'typing' AND until > ? ORDER BY seq DESC LIMIT 1", now).toArray()
        : this.sql.exec("SELECT * FROM signals WHERE seq > ? AND until > ? ORDER BY seq ASC LIMIT 20", after, now).toArray();
    return {
      signal,
      signals: rows.map((row) =>
        row.kind === "typing"
          ? { id: Number(row.seq), kind: "typing" as const, remainingMs: Number(row.until) - now }
          : { id: Number(row.seq), kind: "answer" as const, text: row.text as string, alert: Number(row.alert) === 1 },
      ),
    };
  }

  /**
   * When the person wrote, for the limits (HD-9): times only, kept apart from
   * the messages, so clearing the chat does not hand back what was spent.
   */
  private sentSince(now: number): (since: number) => number {
    this.sql.exec("CREATE TABLE IF NOT EXISTS user_sends (at INTEGER NOT NULL)");
    this.sql.exec("DELETE FROM user_sends WHERE at <= ?", now - 86_400_000);
    return (since) => Number(this.sql.exec("SELECT COUNT(*) AS n FROM user_sends WHERE at > ?", since).toArray()[0]?.n ?? 0);
  }

  /** The chat's revision counter, kept apart from the rows so a clear doesn't reset it. */
  private nextRev(): number {
    this.sql.exec("CREATE TABLE IF NOT EXISTS chat_rev (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL)");
    const row = this.sql
      .exec(
        "INSERT INTO chat_rev (id, rev) VALUES (1, (SELECT COALESCE(MAX(rev), 0) + 1 FROM messages)) ON CONFLICT (id) DO UPDATE SET rev = rev + 1 RETURNING rev",
      )
      .toArray()[0];
    return Number(row?.rev ?? 1);
  }

  private rev(): number {
    this.sql.exec("CREATE TABLE IF NOT EXISTS chat_rev (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL)");
    const row = this.sql.exec("SELECT rev FROM chat_rev WHERE id = 1").toArray()[0];
    return Number(row?.rev ?? 0);
  }

  private latest(): number {
    const row = this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS latest FROM messages WHERE deleted = 0").toArray()[0];
    return Number(row?.latest ?? 0);
  }

  private wakeAll(): void {
    for (const waiter of this.waiters) waiter.wake();
    this.waiters.clear();
  }

  private page(after: number | null, before: number | null, limit: number, since: number | null = null): BotChatMessage[] {
    if (since !== null) {
      return this.sql
        .exec("SELECT * FROM messages WHERE rev > ? ORDER BY rev ASC LIMIT ?", since, limit)
        .toArray()
        .map(rowToMessage);
    }
    if (after !== null) {
      return this.sql
        .exec("SELECT * FROM messages WHERE seq > ? AND deleted = 0 ORDER BY seq ASC LIMIT ?", after, limit)
        .toArray()
        .map(rowToMessage);
    }
    const rows = this.sql
      .exec(
        "SELECT * FROM messages WHERE seq < ? AND deleted = 0 ORDER BY seq DESC LIMIT ?",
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
      const body = (await request.json()) as {
        sender: "user" | "bot";
        text: string;
        buttons?: BotButton[][];
        replyTo?: number;
        limits?: { perMinute: number; perDay: number };
      };
      // How much one person may send this bot (BT-7), counted from when they
      // wrote, whatever has happened to the messages since.
      if (body.sender === "user") {
        const count = this.sentSince(now);
        if (body.limits) {
          if (count(now - 60_000) >= body.limits.perMinute) return json({ error: "rate_limited", retryAfter: 60 }, 429);
          if (count(now - 86_400_000) >= body.limits.perDay) return json({ error: "rate_limited", retryAfter: 3600 }, 429);
        }
        this.sql.exec("INSERT INTO user_sends (at) VALUES (?)", now);
      }
      // A bot may send a chat about one message a second, in bursts of up to
      // five (Telegram's limit): six bot messages in the last five seconds is one too many.
      if (body.sender === "bot") {
        const recent = this.sql
          .exec("SELECT COUNT(*) AS n FROM messages WHERE sender = 'bot' AND created_at > ?", now - 5000)
          .toArray()[0];
        if (Number(recent?.n ?? 0) >= 5) return json({ error: "rate_limited", retryAfter: 1 }, 429);
      }
      const row = this.sql
        .exec(
          "INSERT INTO messages (sender, text, buttons, reply_to, created_at, rev) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
          body.sender,
          body.text,
          body.buttons ? JSON.stringify(body.buttons) : null,
          body.replyTo ?? null,
          now,
          this.nextRev(),
        )
        .toArray()[0]!;
      // The newest 1,000 only.
      this.sql.exec("DELETE FROM messages WHERE seq <= ?", Number(row.seq) - BOT_CHAT_LIMITS.keep);
      // The bot's message has arrived: it is no longer "typing…" (BT-9).
      if (body.sender === "bot") {
        this.signalTable();
        this.sql.exec("UPDATE signals SET until = ? WHERE kind = 'typing' AND until > ?", now, now);
      }
      this.wakeAll();
      return json({ message: rowToMessage(row) });
    }

    if (url.pathname === "/messages" && request.method === "GET") {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? BOT_CHAT_LIMITS.page) || 1, 1), 100);
      const afterParam = url.searchParams.get("after");
      const sinceParam = url.searchParams.get("since");
      const since = sinceParam !== null ? Math.max(0, Number(sinceParam) || 0) : null;
      const beforeParam = url.searchParams.get("before");
      const after = afterParam !== null ? Math.max(0, Number(afterParam) || 0) : null;
      const before = beforeParam !== null ? Number(beforeParam) || null : null;
      const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), BOT_CHAT_LIMITS.waitMaxSeconds);
      const signalParam = url.searchParams.get("signal");
      const signalAfter = signalParam !== null ? Math.max(0, Number(signalParam) || 0) : null;
      let messages = this.page(after, before, limit, since);
      const nothingToShow = () => signalAfter === null || this.signals(signalAfter, Date.now()).signals.length === 0;
      if ((after !== null || since !== null) && messages.length === 0 && wait > 0 && nothingToShow()) {
        await new Promise<void>((resolve) => {
          // The timer is cleared when a message wakes the wait: left pending,
          // it would hold the object (and a test's process) for the full wait.
          const timer = setTimeout(() => {
            this.waiters.delete(waiter);
            resolve();
          }, wait * 1000);
          const waiter = {
            after,
            wake: () => {
              clearTimeout(timer);
              resolve();
            },
          };
          this.waiters.add(waiter);
        });
        messages = this.page(after, null, limit, since);
      }
      return json({ messages, latest: this.latest(), rev: this.rev(), ...this.signals(signalAfter, Date.now()) });
    }

    // sendChatAction (BT-9): "typing…" until the bot's message arrives or the time passes.
    if (url.pathname === "/typing" && request.method === "POST") {
      this.addSignal("typing", now + BOT_CHAT_LIMITS.typingMs, now);
      return json({ ok: true });
    }

    // answerCallbackQuery (BT-9): shown once, as a notice or (alert) a dialog. One answer a press.
    if (url.pathname === "/answer" && request.method === "POST") {
      const body = (await request.json()) as { callbackId: string; text: string; alert?: boolean };
      const added = this.addSignal("answer", now + BOT_CHAT_LIMITS.answerKeepMs, now, body.text, body.alert === true, body.callbackId);
      return json({ ok: true, added });
    }

    if (url.pathname === "/get" && request.method === "GET") {
      const row = this.sql.exec("SELECT * FROM messages WHERE seq = ? AND deleted = 0", Number(url.searchParams.get("id"))).toArray()[0];
      return row ? json({ message: rowToMessage(row) }) : json({ error: "not_found" }, 404);
    }

    if (url.pathname === "/edit" && request.method === "POST") {
      // `quiet`: an edit that isn't one to the person (an AI reply growing), so no "edited" mark.
      const body = (await request.json()) as { id: number; text?: string; buttons?: BotButton[][] | null; quiet?: boolean };
      const current = this.sql.exec("SELECT * FROM messages WHERE seq = ? AND sender = 'bot' AND deleted = 0", body.id).toArray()[0];
      if (!current) return json({ error: "not_found" }, 404);
      const row = this.sql
        .exec(
          "UPDATE messages SET text = ?, buttons = ?, edited_at = ?, rev = ? WHERE seq = ? RETURNING *",
          body.text ?? (current.text as string),
          body.buttons === undefined ? (current.buttons ?? null) : body.buttons ? JSON.stringify(body.buttons) : null,
          body.quiet ? null : now,
          this.nextRev(),
          body.id,
        )
        .toArray()[0]!;
      this.wakeAll();
      return json({ message: rowToMessage(row) });
    }

    if (url.pathname === "/delete" && request.method === "POST") {
      const body = (await request.json()) as { id: number };
      // A tombstone, so a poll with `since` tells the person's screen it's gone.
      const deleted = this.sql
        .exec("UPDATE messages SET deleted = 1, text = '', buttons = NULL, rev = ? WHERE seq = ? AND sender = 'bot' AND deleted = 0 RETURNING seq", this.nextRev(), body.id)
        .toArray();
      this.wakeAll();
      return json({ deleted: deleted.length > 0 }, deleted.length > 0 ? 200 : 404);
    }

    if (url.pathname === "/clear" && request.method === "POST") {
      // The numbering carries on (AUTOINCREMENT), so a cleared chat never reuses an id.
      // The rows go; the numbering (AUTOINCREMENT) and the revision carry on.
      this.nextRev();
      this.sql.exec("DELETE FROM messages");
      this.pruneSignals(now, true);
      // Erasing (the account or the bot is gone) takes the send times as well.
      if (url.searchParams.get("all") === "1") this.sql.exec("DROP TABLE IF EXISTS user_sends");
      this.wakeAll();
      return json({ cleared: true });
    }

    return json({ error: "not_found" }, 404);
  }
}

/** How long a bot's undelivered updates are kept, as Telegram keeps them. */
export const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;
export const UPDATES_MAX = 10_000;
/** How long a webhook has to answer one update. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** One delivery run: at most this many updates, and no new call once it has taken this long. */
export const WEBHOOK_RUN_MAX = 50;
export const WEBHOOK_RUN_MS = 20_000;

export class BotInbox {
  private readonly sql: SqlStorage;
  private readonly waiters = new Set<() => void>();

  private readonly state: ObjectState;
  private readonly deliver: (url: string, init: RequestInit) => Promise<Response>;

  constructor(state: ObjectState, _env?: unknown, deliver?: (url: string, init: RequestInit) => Promise<Response>) {
    this.state = state;
    this.deliver = deliver ?? ((url, init) => fetch(url, init));
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    // The webhook (BT-4): at most one row. The secret is the owner's, sent
    // back on every delivery so their server can check it came from Up.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS webhook (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      url TEXT NOT NULL,
      secret TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error_at INTEGER,
      last_error TEXT
    )`);
    // The bot's send budget: 30 messages a second across all its chats.
    this.sql.exec("CREATE TABLE IF NOT EXISTS sends (at INTEGER NOT NULL)");
  }

  private webhook(): { url: string; secret: string | null; attempts: number; lastErrorAt: number | null; lastError: string | null } | null {
    const row = this.sql.exec("SELECT * FROM webhook WHERE id = 1").toArray()[0];
    if (!row) return null;
    return {
      url: row.url as string,
      secret: (row.secret as string | null) ?? null,
      attempts: Number(row.attempts),
      lastErrorAt: row.last_error_at === null || row.last_error_at === undefined ? null : Number(row.last_error_at),
      lastError: (row.last_error as string | null) ?? null,
    };
  }

  /** Ask for a delivery run now, unless one is already due or the webhook is backing off. */
  private async deliverSoon(now: number): Promise<void> {
    const hook = this.webhook();
    if (!hook || hook.attempts > 0) return;
    const due = (await this.state.storage.getAlarm?.()) ?? null;
    if (due === null || due > now) await this.state.storage.setAlarm?.(now);
  }

  /**
   * Delivers pending updates to the webhook in order; on a failure, tries
   * again later with backoff. Called from the alarm only (HD-9), so there is
   * one run at a time and no request waits on the owner's server: each call
   * has WEBHOOK_TIMEOUT_MS to answer, and a run that has used its time or its
   * count hands the rest to the next alarm.
   */
  private async pushToWebhook(now: number): Promise<void> {
    const started = Date.now();
    for (let i = 0; i < WEBHOOK_RUN_MAX; i++) {
      // Read again each time: the webhook may have been changed or removed meanwhile.
      const hook = this.webhook();
      if (!hook) return;
      const next = this.sql.exec("SELECT update_id, payload FROM updates ORDER BY update_id ASC LIMIT 1").toArray()[0];
      if (!next) return;
      if (i > 0 && Date.now() - started > WEBHOOK_RUN_MS) break;
      let ok = false;
      let problem = "";
      try {
        const response = await this.deliver(hook.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(hook.secret ? { "x-up-bot-api-secret-token": hook.secret, "x-telegram-bot-api-secret-token": hook.secret } : {}),
          },
          body: next.payload as string,
          redirect: "manual",
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        ok = response.status >= 200 && response.status < 300;
        if (!ok) problem = `Wrong response from the webhook: ${response.status}`;
      } catch {
        problem = "Connection to the webhook failed";
      }
      if (!ok) {
        const attempts = hook.attempts + 1;
        this.sql.exec("UPDATE webhook SET attempts = ?, last_error_at = ?, last_error = ? WHERE id = 1", attempts, now, problem);
        // 10 s, 20 s, 40 s … up to 10 minutes between tries; updates expire after 24 h.
        const delay = Math.min(10_000 * 2 ** Math.min(attempts - 1, 6), 600_000);
        await this.state.storage.setAlarm?.(now + delay);
        return;
      }
      this.sql.exec("DELETE FROM updates WHERE update_id = ?", Number(next.update_id));
      this.sql.exec("UPDATE webhook SET attempts = 0 WHERE id = 1");
    }
    // More is waiting: the next run takes it.
    if (this.sql.exec("SELECT 1 AS n FROM updates LIMIT 1").toArray().length > 0 && this.webhook()) {
      await this.state.storage.setAlarm?.(Date.now());
    }
  }

  async alarm(): Promise<void> {
    this.prune(Date.now());
    await this.pushToWebhook(Date.now());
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
      // A webhook gets it from the alarm, at once unless deliveries are already backing off.
      await this.deliverSoon(now);
      return json({ updateId });
    }

    if (url.pathname === "/webhook" && request.method === "GET") {
      const hook = this.webhook();
      const pending = Number(this.sql.exec("SELECT COUNT(*) AS n FROM updates").toArray()[0]?.n ?? 0);
      return json({ webhook: hook, pending });
    }

    if (url.pathname === "/webhook" && request.method === "PUT") {
      const body = (await request.json()) as { url: string | null; secret?: string | null; dropPending?: boolean };
      if (body.dropPending) this.sql.exec("DELETE FROM updates");
      if (body.url) {
        this.sql.exec(
          "INSERT INTO webhook (id, url, secret, attempts) VALUES (1, ?, ?, 0) ON CONFLICT (id) DO UPDATE SET url = excluded.url, secret = excluded.secret, attempts = 0, last_error_at = NULL, last_error = NULL",
          body.url,
          body.secret ?? null,
        );
        await this.deliverSoon(now);
      } else {
        this.sql.exec("DELETE FROM webhook");
        await this.state.storage.deleteAlarm?.();
      }
      return json({ ok: true });
    }

    // The bot's send budget: 30 a second across all its chats.
    if (url.pathname === "/spend" && request.method === "POST") {
      this.sql.exec("DELETE FROM sends WHERE at <= ?", now - 1000);
      const used = Number(this.sql.exec("SELECT COUNT(*) AS n FROM sends").toArray()[0]?.n ?? 0);
      if (used >= 30) return json({ error: "rate_limited", retryAfter: 1 }, 429);
      this.sql.exec("INSERT INTO sends (at) VALUES (?)", now);
      return json({ ok: true });
    }

    // getUpdates' storage half (used by BT-4): every update with an id at or
    // above `offset`; asking with an offset confirms everything below it.
    if (url.pathname === "/updates" && request.method === "GET") {
      if (this.webhook()) return json({ error: "webhook_active" }, 409);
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
          const timer = setTimeout(() => {
            this.waiters.delete(wake);
            resolve();
          }, wait * 1000);
          const wake = () => {
            clearTimeout(timer);
            resolve();
          };
          this.waiters.add(wake);
        });
        updates = read();
      }
      return json({ updates });
    }

    if (url.pathname === "/clear" && request.method === "POST") {
      this.sql.exec("DELETE FROM updates");
      return json({ cleared: true });
    }

    // The bot is gone (HD-9): its queued updates, where its webhook was and
    // the webhook's secret, and its send counter.
    if (url.pathname === "/erase" && request.method === "POST") {
      this.sql.exec("DELETE FROM updates");
      this.sql.exec("DELETE FROM webhook");
      this.sql.exec("DELETE FROM sends");
      await this.state.storage.deleteAlarm?.();
      for (const wake of this.waiters) wake();
      this.waiters.clear();
      return json({ erased: true });
    }

    return json({ error: "not_found" }, 404);
  }
}
