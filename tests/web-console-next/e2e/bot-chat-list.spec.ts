// up-bots BT-10: bot chats in their place in the chat list.
//
// Asha has a real encrypted chat with Ben (the fake server, the real crypto
// module) and two bot chats (a mocked bots API that keeps unread, pin, mute
// and archive as the bots worker does). The list orders all three by their
// last message, shows the bot chats' unread counts and their "not end-to-end
// encrypted" mark, and pins, mutes, archives, marks and clears them with the
// same row menu every chat has (up-flow FL-1).
import { expect, test, type BrowserContext, type Route } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { DESKTOP, HOME, enter, member, newChat, ownBubble, say } from "./actions-helpers";

interface BotChatState {
  bot: { id: string; username: string; displayName: string; about: string; description: string; photo: null; commands: never[] };
  lastMessageAt: string;
  lastText: string;
  lastFrom: "user" | "bot";
  unread: number;
  pinnedAt: string | null;
  mutedUntil: string | null;
  archived: boolean;
  messages: Array<{ id: number; from: "user" | "bot"; text: string; createdAt: string }>;
}

function botChat(username: string, displayName: string): BotChatState {
  const n = username.length.toString(16).padStart(2, "0");
  return {
    bot: { id: `bot_${n.repeat(16)}`, username, displayName, about: "", description: "", photo: null, commands: [] },
    lastMessageAt: new Date().toISOString(),
    lastText: "",
    lastFrom: "user",
    unread: 0,
    pinnedAt: null,
    mutedUntil: null,
    archived: false,
    messages: [],
  };
}

/** The bots API for one person, with the list state the bots worker keeps (BT-10). */
async function botRoutes(context: BrowserContext, chats: BotChatState[]) {
  const patches: Array<{ bot: string; body: Record<string, unknown> }> = [];
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "content-type": "application/json",
  };
  const reply = (route: Route, status: number, data: unknown) =>
    route.fulfill({ status, headers, body: JSON.stringify({ data, meta: { requestId: "req_e2e", cursor: null } }) });
  const summary = ({ messages: _messages, ...chat }: BotChatState) => chat;
  await context.route(/\/v1\/bots(\/.*)?(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/v1/bots/chats") {
      const listed = [...chats].sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1)).map(summary);
      return reply(route, 200, { chats: listed });
    }
    const byName = /^\/v1\/bots\/by-username\/(.+)$/.exec(path);
    if (byName) {
      const found = chats.find((c) => c.bot.username.toLowerCase() === byName[1]!.toLowerCase());
      return found ? reply(route, 200, { bot: found.bot }) : route.fulfill({ status: 404, headers, body: JSON.stringify({ error: { code: "not_found", message: "Bot not found", details: {} } }) });
    }
    if (path === "/v1/bots/search") return reply(route, 200, { bots: [] });
    const scoped = /^\/v1\/bots\/chats\/(bot_[0-9a-f]{32})(\/messages)?$/.exec(path);
    const chat = scoped ? chats.find((c) => c.bot.id === scoped[1]) : undefined;
    if (chat && scoped![2]) {
      const since = url.searchParams.get("since");
      if (since !== null) {
        await new Promise((r) => setTimeout(r, 300));
        return reply(route, 200, { messages: chat.messages.filter((m) => m.id > Number(since)), latest: chat.messages.length, rev: chat.messages.length });
      }
      return reply(route, 200, { messages: chat.messages, latest: chat.messages.length, rev: chat.messages.length, blocked: false });
    }
    if (chat && !scoped![2] && request.method() === "DELETE") {
      chats.splice(chats.indexOf(chat), 1);
      return reply(route, 200, { left: true });
    }
    if (chat && request.method() === "PATCH") {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      patches.push({ bot: chat.bot.username, body });
      if (typeof body.pinned === "boolean") chat.pinnedAt = body.pinned ? new Date().toISOString() : null;
      if (body.mutedUntil !== undefined) chat.mutedUntil = body.mutedUntil as string | null;
      if (typeof body.archived === "boolean") chat.archived = body.archived;
      if (body.read === true) chat.unread = 0;
      if (body.read === false) chat.unread = Math.max(chat.unread, 1);
      return reply(route, 200, { chat: summary(chat) });
    }
    return route.fulfill({ status: 404, headers, body: JSON.stringify({ error: { code: "not_found", message: path, details: {} } }) });
  });
  return {
    patches,
    /** The bot writes to the person: one more unread, and the chat's last message. */
    says(chat: BotChatState, text: string) {
      const createdAt = new Date().toISOString();
      chat.messages.push({ id: chat.messages.length + 1, from: "bot", text, createdAt });
      chat.lastMessageAt = createdAt;
      chat.lastText = text;
      chat.lastFrom = "bot";
      chat.unread += 1;
    },
  };
}

test.use({ viewport: DESKTOP });

test("bot chats sit in the list by time with the other chats, with unread counts, and take pin, mute and archive", async ({ browser }) => {
  const network = new FakeUpNetwork([ASHA, BEN]);
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const weather = botChat("WeatherBot", "Weather");
  const news = botChat("NewsBot", "News");
  const bots = await botRoutes(asha.context, [weather, news]);
  // The quiet bot's last message is a minute older, so the two are never stamped in the same millisecond.
  news.lastMessageAt = new Date(Date.now() - 60_000).toISOString();
  bots.says(weather, "Rain at four.");

  await enter(ben.page);
  await enter(asha.page);
  const page = asha.page;
  const list = page.getByTestId("chat-list");
  const rows = list.locator('[data-testid="chat-row"], [data-testid="bot-chat-row"]');
  const botRow = (name: string) => list.locator(`[data-testid="bot-chat-row"][data-bot="${name}"]`);
  const order = async () => rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-bot") ?? el.getAttribute("data-kind")));
  // Choose from a row's own menu, then wait for the menu to close (it fades out) before the next step opens another.
  const choose = async (displayName: string, action: string) => {
    await page.getByRole("menu", { name: `Chat options for ${displayName}` }).getByTestId(`chat-action-${action}`).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  };
  const refresh = async () => {
    // The list asks again when the page comes back on screen (and every 20 s).
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  };

  // An encrypted chat with Ben, after the bots' last messages: it is first.
  await newChat(page, "Ben Okafor");
  await say(page, "Lunch at one?");
  // In the thread, so in the device's store, before the page is loaded again.
  await expect(ownBubble(page, "Lunch at one?")).toBeVisible();
  await expect(page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).getByTestId("chat-row-preview")).toHaveText("Lunch at one?");
  await page.goto(HOME);
  await expect(botRow("WeatherBot")).toBeVisible({ timeout: 30_000 });
  await expect.poll(order).toEqual(["direct", "WeatherBot", "NewsBot"]);

  // Drawn as a chat row, and still marked: a bot, and not end-to-end encrypted.
  await expect(botRow("WeatherBot").getByTestId("bot-chat-row-preview")).toHaveText("Rain at four.");
  await expect(botRow("WeatherBot").getByTestId("bot-chat-row-unread")).toHaveText("1");
  await expect(botRow("WeatherBot")).toContainText("bot");
  await expect(botRow("WeatherBot").getByLabel("Not end-to-end encrypted")).toBeVisible();
  await expect(botRow("NewsBot").getByTestId("bot-chat-row-unread")).toHaveCount(0);

  // The quiet bot writes twice: it moves above everything, with its count.
  bots.says(news, "Markets open higher.");
  bots.says(news, "Ferry strike called off.");
  await refresh();
  await expect.poll(order).toEqual(["NewsBot", "direct", "WeatherBot"]);
  await expect(botRow("NewsBot").getByTestId("bot-chat-row-unread")).toHaveText("2");
  await expect(botRow("NewsBot")).toHaveAttribute("data-unread", "true");

  // Unread: the two bot chats, not the chat with Ben (Asha wrote last there).
  await page.getByTestId("filter-unread").click();
  await expect.poll(order).toEqual(["NewsBot", "WeatherBot"]);
  await page.getByTestId("filter-groups").click();
  await expect(rows).toHaveCount(0);
  await page.getByTestId("filter-all").click();

  // Pin the older bot chat: it goes to the top and says so.
  await botRow("WeatherBot").click({ button: "right" });
  await choose("Weather", "pin");
  await expect.poll(order).toEqual(["WeatherBot", "NewsBot", "direct"]);
  await expect(botRow("WeatherBot").getByTestId("bot-chat-pinned")).toBeVisible();
  expect(bots.patches.at(-1)).toEqual({ bot: "WeatherBot", body: { pinned: true } });

  // Mute it, from the button a mouse shows on the row. A touch screen has no such button
  // (it is there only to hang the long-press menu from), so there the menu is opened as before.
  if (await page.evaluate(() => window.matchMedia("(hover: hover) and (pointer: fine)").matches)) {
    await botRow("WeatherBot").hover();
    await list.locator('[data-testid="bot-chat-row-menu"]').first().click();
  } else {
    await expect(list.locator('[data-testid="bot-chat-row-menu"]').first()).toHaveCSS("pointer-events", "none");
    await botRow("WeatherBot").click({ button: "right" });
  }
  await choose("Weather", "mute");
  // For how long, as for every chat (FL-2): 8 hours, a week, or always.
  await expect(page.getByTestId("mute-dialog")).toContainText("Bot chats don't send notifications");
  await page.getByTestId("mute-8h").click();
  await expect(botRow("WeatherBot").getByTestId("bot-chat-muted")).toBeVisible();
  await expect(botRow("WeatherBot")).toHaveAttribute("data-muted", "true");
  const until = Date.parse(String(bots.patches.at(-1)?.body.mutedUntil));
  expect(bots.patches.at(-1)?.bot).toBe("WeatherBot");
  expect(Math.abs(until - (Date.now() + 8 * 3_600_000))).toBeLessThan(60_000);
  // Unmute takes no question; then mute until it is unmuted.
  await botRow("WeatherBot").click({ button: "right" });
  await choose("Weather", "mute");
  expect(bots.patches.at(-1)).toEqual({ bot: "WeatherBot", body: { mutedUntil: null } });
  await expect(botRow("WeatherBot")).toHaveAttribute("data-muted", "false");
  await botRow("WeatherBot").click({ button: "right" });
  await choose("Weather", "mute");
  await page.getByTestId("mute-always").click();
  expect(bots.patches.at(-1)).toEqual({ bot: "WeatherBot", body: { mutedUntil: "forever" } });
  await expect(botRow("WeatherBot")).toHaveAttribute("data-muted", "true");

  // Archive the other: it leaves the list for Archived, and comes back from there.
  await botRow("NewsBot").click({ button: "right" });
  await choose("News", "archive");
  await expect.poll(order).toEqual(["WeatherBot", "direct"]);
  await expect(page.getByTestId("archived-count")).toHaveText("1");
  await page.getByTestId("archived-toggle").click();
  await expect.poll(order).toEqual(["NewsBot"]);
  await botRow("NewsBot").click({ button: "right" });
  await choose("News", "archive");
  await expect.poll(order).toEqual(["WeatherBot", "NewsBot", "direct"]);

  // Opening a bot chat reads it: the banner is there, and the count goes from the list.
  await botRow("NewsBot").click();
  await expect(page.getByTestId("bot-not-encrypted")).toContainText("aren't end-to-end encrypted");
  await expect.poll(() => bots.patches.some((p) => p.bot === "NewsBot" && p.body.read === true)).toBe(true);
  await expect(botRow("NewsBot").getByTestId("bot-chat-row-unread")).toHaveCount(0);
  await expect(botRow("NewsBot")).toHaveAttribute("aria-current", "page");
  // The muted, pinned chat was not opened: its count stays.
  await expect(botRow("WeatherBot").getByTestId("bot-chat-row-unread")).toHaveText("1");

  // Mark as unread, from the same menu: it counts one again.
  await page.goto(HOME);
  await expect(botRow("NewsBot")).toBeVisible();
  await botRow("NewsBot").click({ button: "right" });
  await choose("News", "unread");
  await expect(botRow("NewsBot").getByTestId("bot-chat-row-unread")).toHaveText("1");
  expect(bots.patches.at(-1)).toEqual({ bot: "NewsBot", body: { read: false } });

  // A search finds a bot chat by name, among the chats.
  await page.getByTestId("chat-search").fill("weath");
  await expect.poll(order).toEqual(["WeatherBot"]);
  await page.getByTestId("chat-search").fill("");

  // Delete chat asks first, then clears the chat with the bot: it leaves the list.
  await botRow("NewsBot").click({ button: "right" });
  await page.getByRole("menu", { name: "Chat options for News" }).getByTestId("chat-action-delete").click();
  await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("Clear this chat?");
  await page.getByRole("button", { name: "Clear chat" }).click();
  await expect.poll(order).toEqual(["WeatherBot", "direct"]);

  expect(asha.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
