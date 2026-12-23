// up-bots BT-3: a bot chat in the messenger, against a mocked API. Opening a
// bot by its address, the "not end-to-end encrypted" banner, Start, the bot's
// answer arriving by the held poll, its buttons, the command menu, finding
// the bot by searching, and clearing the chat.
import { expect, test, type BrowserContext, type Route } from "@playwright/test";
import { MockApi } from "./mock-api";

const DESKTOP = { width: 1280, height: 800 };
const HOME = "/w/harbour-street";
const BOT_ID = `bot_${"b0".repeat(16)}`;
const BOT = {
  id: BOT_ID,
  username: "WeatherBot",
  displayName: "Weather",
  about: "Forecasts on demand",
  description: "Ask me about the weather anywhere.",
  photo: null,
  commands: [
    { command: "start", description: "Say hello" },
    { command: "today", description: "Today's weather" },
  ],
};

interface BotMock {
  blocked: boolean;
  reports: unknown[];
  sent: unknown[];
  pressed: unknown[];
  started: unknown[];
  left: number;
  /** What the bot says on the next poll. */
  queue: unknown[];
  /** BT-9: "typing…" (for `remainingMs`) or an answer to a button press, delivered with the next poll. */
  signal(signal: { kind: "typing"; remainingMs: number } | { kind: "answer"; text: string; alert: boolean }): void;
  /** The `signal` cursors the messenger polled with. */
  cursors: number[];
}

async function botRoutes(context: BrowserContext): Promise<BotMock> {
  const signals: Array<Record<string, unknown> & { id: number }> = [];
  const mock: BotMock = {
    blocked: false,
    reports: [],
    sent: [],
    pressed: [],
    started: [],
    left: 0,
    queue: [],
    signal: (signal) => void signals.push({ ...signal, id: signals.length + 1 }),
    cursors: [],
  };
  let messages: any[] = [];
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "content-type": "application/json",
  };
  const reply = (route: Route, status: number, data: unknown) =>
    route.fulfill({ status, headers, body: JSON.stringify({ data, meta: { requestId: "req_e2e", cursor: null } }) });
  const add = (from: "user" | "bot", text: string, extra: Record<string, unknown> = {}) => {
    const message = { id: messages.length + 1, from, text, createdAt: new Date().toISOString(), ...extra };
    messages.push(message);
    return message;
  };
  await context.route(/\/v1\/bots(\/.*)?(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const url = new URL(request.url());
    const path = url.pathname;
    const body = request.postDataJSON?.() ?? null;
    if (path === "/v1/bots/by-username/WeatherBot" || path === "/v1/bots/by-username/weatherbot") return reply(route, 200, { bot: BOT });
    if (path.startsWith("/v1/bots/by-username/")) {
      return route.fulfill({ status: 404, headers, body: JSON.stringify({ error: { code: "not_found", message: "Bot not found", details: {} } }) });
    }
    if (path === "/v1/bots/search") return reply(route, 200, { bots: url.searchParams.get("q")?.startsWith("wea") ? [BOT] : [] });
    if (path === "/v1/bots/chats") {
      const last = messages.at(-1);
      return reply(route, 200, {
        chats: last ? [{ bot: BOT, lastMessageAt: last.createdAt, lastText: last.text, lastFrom: last.from }] : [],
      });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/start`) {
      mock.started.push(body);
      return reply(route, 201, { message: add("user", "/start") });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/messages` && request.method() === "POST") {
      mock.sent.push(body);
      return reply(route, 201, { message: add("user", (body as { text: string }).text) });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/messages`) {
      // The messenger polls by revision; here every change is a new message, so the revision is the count.
      const after = Number(url.searchParams.get("since") ?? url.searchParams.get("after") ?? -1);
      if (after >= 0) {
        // The held poll: answer with what the bot queued, or nothing after a short wait.
        // A bot answers what was said to it: never before the person's message
        // has arrived (a poll can land between queueing the answer and the click).
        const next = (messages.at(-1)?.from === "user" ? mock.queue.shift() : undefined) as { text: string; buttons?: unknown } | undefined;
        // Signals after the poll's cursor, as the bots worker sends them (BT-9).
        const cursor = url.searchParams.get("signal");
        if (cursor !== null) mock.cursors.push(Number(cursor));
        const waiting = () => (cursor === null ? [] : signals.filter((s) => s.id > Number(cursor)));
        if (next) add("bot", next.text, next.buttons ? { buttons: next.buttons } : {});
        else if (waiting().length === 0) await new Promise((r) => setTimeout(r, 300));
        // Read once, after the wait, so the cursor never passes a signal that was not sent.
        const pending = waiting();
        return reply(route, 200, {
          messages: messages.filter((m) => m.id > after),
          latest: messages.length,
          rev: messages.length,
          signal: pending.at(-1)?.id ?? (cursor === null ? signals.length : Number(cursor)),
          signals: pending,
        });
      }
      return reply(route, 200, { messages, latest: messages.length, rev: messages.length, blocked: mock.blocked, signal: signals.length, signals: [] });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/block`) {
      mock.blocked = request.method() === "POST";
      return reply(route, 200, { blocked: mock.blocked });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/report`) {
      mock.reports.push(body);
      return reply(route, 201, { reported: true });
    }
    if (path === `/v1/bots/chats/${BOT_ID}/callback`) {
      mock.pressed.push(body);
      return reply(route, 202, { callbackId: "cb1" });
    }
    if (path === `/v1/bots/chats/${BOT_ID}` && request.method() === "DELETE") {
      mock.left += 1;
      messages = [];
      return reply(route, 200, { left: true });
    }
    return route.fulfill({ status: 404, headers, body: JSON.stringify({ error: { code: "not_found", message: path, details: {} } }) });
  });
  return mock;
}

test.describe("bot chats (up-bots BT-3)", () => {
  test.use({ viewport: DESKTOP });

  test("open a bot, Start, get an answer with buttons, press one, use the command menu, find it again, clear it", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    const bot = await botRoutes(context);

    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await expect(page.getByTestId("messenger-shell")).toBeVisible();

    await page.goto(`${HOME}/b/WeatherBot`);
    await expect(page.getByTestId("bot-conversation")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("bot-not-encrypted")).toContainText("aren't end-to-end encrypted");
    await expect(page.getByTestId("bot-intro")).toContainText("Ask me about the weather anywhere.");

    bot.queue.push({ text: "Hello! Pick a city.", buttons: [[{ text: "Paris", callbackData: "city:paris" }]] });
    await page.getByTestId("bot-start").click();
    await expect(page.getByTestId("bot-bubble").filter({ hasText: "/start" })).toBeVisible();
    expect(bot.started).toEqual([{ name: "Asha Rao" }]);
    await expect(page.getByTestId("bot-bubble").filter({ hasText: "Hello! Pick a city." })).toBeVisible({ timeout: 10_000 });

    await page.getByTestId("bot-button").filter({ hasText: "Paris" }).click();
    await expect.poll(() => bot.pressed).toEqual([{ messageId: 2, data: "city:paris", name: "Asha Rao" }]);

    await page.getByTestId("bot-composer").fill("/to");
    await expect(page.getByTestId("bot-command-menu")).toContainText("/today");
    await page.getByTestId("bot-command-menu").getByRole("button", { name: /today/ }).click();
    await expect.poll(() => bot.sent).toEqual([{ text: "/today", name: "Asha Rao" }]);

    // The chat is in the list; searching for a bot finds it too.
    await page.goto(HOME);
    await expect(page.getByTestId("bot-chat-row")).toContainText("Weather");
    await page.getByTestId("chat-search").fill("@wea");
    await expect(page.getByTestId("bot-chat-row")).toHaveCount(1);

    await page.getByTestId("bot-chat-row").click();
    await expect(page.getByTestId("bot-conversation")).toBeVisible();
    await page.getByTestId("bot-clear").click();
    await page.getByRole("button", { name: "Clear chat" }).click();
    await expect.poll(() => bot.left).toBe(1);
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
  });

  test("BT-9: the bot's typing shows until its message arrives or the time passes, and its answer to a press is a notice or a dialog", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    const bot = await botRoutes(context);
    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await page.goto(`${HOME}/b/WeatherBot`);
    await expect(page.getByTestId("bot-conversation")).toBeVisible({ timeout: 30_000 });
    bot.queue.push({ text: "Hello! Pick a city.", buttons: [[{ text: "Paris", callbackData: "city:paris" }]] });
    await page.getByTestId("bot-start").click();
    await expect(page.getByTestId("bot-bubble").filter({ hasText: "Hello! Pick a city." })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("bot-typing")).toHaveCount(0);

    // Typing, then the bot's message: the message ends it.
    bot.signal({ kind: "typing", remainingMs: 5000 });
    await expect(page.getByTestId("bot-typing")).toHaveText("typing…");
    await expect(page.getByTestId("bot-typing-bubble")).toBeVisible();
    await page.getByTestId("bot-composer").fill("Paris tomorrow?");
    bot.queue.push({ text: "Sunny, 21°." });
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-bubble").filter({ hasText: "Sunny, 21°." })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("bot-typing")).toHaveCount(0);
    await expect(page.getByTestId("bot-typing-bubble")).toHaveCount(0);
    // Where the bot's name line was, it is back.
    await expect(page.getByTestId("bot-conversation")).toContainText("@WeatherBot");

    // Typing with no message after it: it ends by itself when its time is up.
    bot.signal({ kind: "typing", remainingMs: 1500 });
    await expect(page.getByTestId("bot-typing")).toBeVisible();
    await expect(page.getByTestId("bot-typing")).toHaveCount(0, { timeout: 5_000 });

    // A press, and the bot's answer as a brief notice that goes away.
    await page.getByTestId("bot-button").filter({ hasText: "Paris" }).click();
    await expect.poll(() => bot.pressed.length).toBe(1);
    bot.signal({ kind: "answer", text: "Paris it is", alert: false });
    await expect(page.getByTestId("bot-notice")).toHaveText("Paris it is");
    await expect(page.getByTestId("bot-alert")).toHaveCount(0);
    await expect(page.getByTestId("bot-notice")).toHaveCount(0, { timeout: 8_000 });

    // With show_alert, a dialog that stays until dismissed.
    bot.signal({ kind: "answer", text: "No trains to Paris today.", alert: true });
    await expect(page.getByTestId("bot-alert")).toContainText("No trains to Paris today.");
    await expect(page.getByTestId("bot-alert")).toContainText("Weather");
    await page.waitForTimeout(600);
    await expect(page.getByTestId("bot-alert")).toBeVisible();
    await page.getByTestId("bot-alert-ok").click();
    await expect(page.getByTestId("bot-alert")).toHaveCount(0);

    // Each signal was shown once: the poll's cursor moved past all four.
    await expect.poll(() => bot.cursors.at(-1)).toBe(4);
  });

  test("block, unblock and report a bot (BT-7)", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    const bot = await botRoutes(context);
    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await page.goto(`${HOME}/b/WeatherBot`);
    await expect(page.getByTestId("bot-conversation")).toBeVisible({ timeout: 30_000 });

    await page.getByTestId("bot-block").click();
    await expect(page.getByTestId("bot-blocked")).toContainText("You blocked @WeatherBot");
    expect(bot.blocked).toBe(true);
    await page.getByTestId("bot-unblock").click();
    await expect(page.getByTestId("bot-blocked")).toHaveCount(0);
    expect(bot.blocked).toBe(false);

    await page.getByTestId("bot-report").click();
    await page.getByRole("button", { name: "Report" }).click();
    await expect(page.getByTestId("bot-reported")).toContainText("Up's team will look at @WeatherBot");
    expect(bot.reports).toEqual([{ reason: "Reported from the messenger as spam or abuse" }]);
    // up-safety SF-2: the workspace's owners are told too: which bot, a reason, no messages.
    await expect.poll(() => api.reports).toEqual([{ reportedBotId: BOT_ID, reportedBotUsername: "WeatherBot", reason: "spam" }]);
  });

  test("a bot that doesn't exist says so", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await botRoutes(context);
    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await page.goto(`${HOME}/b/NobodyBot`);
    await expect(page.getByTestId("bot-missing")).toContainText("There's no bot called @NobodyBot");
  });
});
