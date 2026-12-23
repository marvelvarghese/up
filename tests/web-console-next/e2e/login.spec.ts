// UP-8: signing in to Up, in a real browser, against a mocked API.
//
// The welcome screen, the email step, the six code boxes (typing, paste,
// backspace, auto-submit), the resend countdown, the test environment's code,
// the "Profile info" name step, and the invitation screens; at 390 px and at
// 1280 px, light and dark. The sign-in routes are played here, on top of the
// messenger's mock (mock-api.ts), and nothing leaves the machine.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { MockApi, ORG_ID, type MockOptions } from "./mock-api";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise, screenshot } from "./engine-noise";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(here, ".screenshots", "login");
mkdirSync(SHOTS, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const HOME = "/w/harbour-street";
const CODE = "482913";
const SESSION = "e2e-mock-session";

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

interface SignInMock {
  api: MockApi;
  starts: { email: string }[];
  completes: { challengeId: string; code: string }[];
  phoneStarts: { phone: string }[];
  phoneVerifies: { challengeId: string; code: string; displayName?: string }[];
}

/**
 * The messenger's mock, plus the two sign-in routes: start hands back a
 * challenge (and, unless `debugCode` is false, the code itself, as stage's
 * local_debug delivery does); complete accepts only CODE.
 */
async function signInMock(
  context: BrowserContext,
  options: {
    displayName?: string | null;
    debugCode?: boolean;
    organizations?: MockOptions["organizations"];
    myInvitations?: MockOptions["myInvitations"];
    /** What GET /v1/auth/methods answers (up-phone). */
    methods?: string[];
    /** The number already has an account (up-phone). */
    knownNumber?: boolean;
  } = {},
): Promise<SignInMock> {
  const api = new MockApi({
    directory: true,
    myInvitations: options.myInvitations ?? null,
    ...(options.organizations ? { organizations: options.organizations } : {}),
  });
  api.user.displayName = options.displayName === undefined ? "Asha Rao" : options.displayName;
  await api.install(context);
  const mock: SignInMock = { api, starts: [], completes: [], phoneStarts: [], phoneVerifies: [] };
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "content-type": "application/json",
  };
  const reply = (route: Route, status: number, payload: unknown) => route.fulfill({ status, headers, body: JSON.stringify(payload) });
  await context.route(/\/v1\/auth\/methods$/, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : reply(route, 200, { data: { methods: options.methods ?? ["phone", "email", "oauth"] }, meta: { requestId: "req_e2e", cursor: null } }),
  );
  await context.route(/\/v1\/auth\/phone\/(start|verify)$/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const body = request.postDataJSON() as Record<string, string>;
    api.requests.push({ method: request.method(), path: new URL(request.url()).pathname, body });
    if (request.url().endsWith("/start")) {
      mock.phoneStarts.push({ phone: body.phone! });
      return reply(route, 200, {
        data: {
          challengeId: `chl_p${mock.phoneStarts.length}`,
          expiresAt: "2026-12-10T10:05:00.000Z",
          resendAfter: "2026-12-10T10:00:30.000Z",
          maskedPhone: "+44 •••• ••0123",
          delivery: options.debugCode === false ? { mode: "sms" } : { mode: "local_debug", code: CODE },
        },
        meta: { requestId: "req_e2e", cursor: null },
      });
    }
    mock.phoneVerifies.push({ challengeId: body.challengeId!, code: body.code!, ...(body.displayName ? { displayName: body.displayName } : {}) });
    if (body.code !== CODE) {
      return reply(route, 400, { error: { code: "invalid_code", message: "That code isn't right", details: { attemptsLeft: 4 }, requestId: "req_e2e" } });
    }
    if (!options.knownNumber && !body.displayName) {
      return reply(route, 422, { error: { code: "display_name_required", message: "Tell us your name to finish", details: {}, requestId: "req_e2e" } });
    }
    if (body.displayName) api.user.displayName = body.displayName;
    return reply(route, 200, {
      data: {
        token: SESSION,
        tokenType: "bearer",
        expiresAt: "2026-12-11T10:00:00.000Z",
        isNewUser: !options.knownNumber,
        user: { id: api.user.id, email: api.user.email, displayName: api.user.displayName },
      },
      meta: { requestId: "req_e2e", cursor: null },
    });
  });
  await context.route(/\/v1\/auth\/login\/(start|complete)$/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const body = request.postDataJSON() as Record<string, string>;
    api.requests.push({ method: request.method(), path: new URL(request.url()).pathname, body });
    if (request.url().endsWith("/start")) {
      mock.starts.push({ email: body.email! });
      return reply(route, 200, {
        data: {
          challengeId: `chl_${mock.starts.length}`,
          expiresAt: "2026-12-10T10:10:00.000Z",
          delivery: options.debugCode === false ? { mode: "email", emailHint: "a***@example.com" } : { mode: "local_debug", emailHint: "a***@example.com", code: CODE },
        },
        meta: { requestId: "req_e2e", cursor: null },
      });
    }
    mock.completes.push({ challengeId: body.challengeId!, code: body.code! });
    if (body.code !== CODE) {
      return reply(route, 401, { error: { code: "invalid_code", message: "Invalid or expired code", details: {}, requestId: "req_e2e" } });
    }
    return reply(route, 200, {
      data: { token: SESSION, tokenType: "bearer", expiresAt: "2026-12-11T10:00:00.000Z", user: { id: api.user.id, email: api.user.email, displayName: api.user.displayName } },
      meta: { requestId: "req_e2e", cursor: null },
    });
  });
  return mock;
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    const url = message.location().url;
    // Expected failed fetches: a wrong code (401) and routes the mock leaves at 404.
    if (/\/v1\/(auth\/login\/complete|auth\/phone\/verify|invitations\/mine|organizations\/[^/]+\/directory)$/.test(url)) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function toEmail(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByTestId("welcome-start").click();
  await page.getByTestId("use-email").click();
  await expect(page.getByRole("heading", { name: "Enter your email" })).toBeVisible();
}

async function toCode(page: Page, email = "asha@example.com"): Promise<void> {
  await toEmail(page);
  await page.getByTestId("email-input").fill(email);
  await page.getByTestId("email-next").click();
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
}

const digit = (page: Page, n: number) => page.getByTestId(`code-digit-${n}`);

async function pasteInto(page: Page, n: number, text: string): Promise<void> {
  await digit(page, n).evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text", value);
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    // Firefox drops clipboardData given to a script-made ClipboardEvent (a
    // real paste carries it); set it on the event so every engine sees it.
    if (!event.clipboardData?.getData("text")) Object.defineProperty(event, "clipboardData", { value: data });
    el.dispatchEvent(event);
  }, text);
}

test.describe("sign-in at 390 px", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test("welcome, email, code by paste, then a name for a new account, then the messenger", async ({ context, page }) => {
    const mock = await signInMock(context, { displayName: null });
    const problems = watch(page);
    await page.goto("/login");

    // The welcome screen fills the phone; its button sits near the bottom.
    await expect(page.getByRole("heading", { name: "Welcome to Up" })).toBeVisible();
    await expect(page.getByText("Private messages for the people you choose. End-to-end encrypted.")).toBeVisible();
    const start = await page.getByTestId("welcome-start").boundingBox();
    expect(start!.y + start!.height).toBeGreaterThan(PHONE.height * 0.82);
    await expect(page.getByTestId("how-to-panel")).toBeHidden();
    await expect(page.getByText(/bearer/i)).toHaveCount(0);
    await shot(page, "welcome-phone");

    await page.getByTestId("welcome-start").click();
    await expect(page.getByRole("heading", { name: "Enter your phone number" })).toBeVisible();
    await page.getByTestId("use-email").click();
    await expect(page.getByText("We'll send you a 6-digit code. There's no password.")).toBeVisible();
    await expect(page.getByTestId("email-input")).toBeFocused();
    await expect(page.getByTestId("oauth-providers")).toHaveCount(0);

    // Inline validation, announced, and nothing sent.
    await page.getByTestId("email-input").fill("asha@");
    await page.getByTestId("email-next").click();
    await expect(page.getByTestId("email-error")).toContainText("doesn't look like an email");
    await expect(page.getByTestId("email-input")).toHaveAttribute("aria-invalid", "true");
    expect(mock.starts).toHaveLength(0);
    await page.getByTestId("email-input").fill("asha@example.com");
    await shot(page, "email-step");
    await page.getByTestId("email-next").click();

    // The code step: the address, the test code, the countdown.
    await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
    expect(mock.starts).toEqual([{ email: "asha@example.com" }]);
    await expect(page.getByTestId("code-email")).toHaveText("asha@example.com");
    await expect(page.getByTestId("debug-code")).toContainText(`Test environment — code: ${CODE}`);
    await expect(page.getByTestId("resend-countdown")).toContainText(/Resend code in 0:(30|29|28)/);
    await expect(digit(page, 1)).toBeFocused();
    await shot(page, "code-step-phone");

    // Pasting the whole code into the first box fills all six and signs in.
    await pasteInto(page, 1, CODE);
    await expect(page.getByRole("heading", { name: "Profile info" })).toBeVisible();
    expect(mock.completes).toEqual([{ challengeId: "chl_1", code: CODE }]);

    // No name yet: "Profile info" asks for one.
    await expect(page.getByTestId("name-input")).toBeFocused();
    await expect(page.getByTestId("photo-add")).toBeEnabled();
    await page.getByTestId("name-next").click();
    await expect(page.getByTestId("name-error")).toHaveText("Enter your name.");
    await page.getByTestId("name-input").fill("Asha Rao");
    await shot(page, "name-step");
    await page.getByTestId("name-next").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    const named = mock.api.calls("PATCH", /^\/v1\/auth\/profile$/).filter((r) => "displayName" in ((r.body ?? {}) as object));
    expect(named.map((r) => r.body)).toEqual([{ displayName: "Asha Rao" }]);
    expect(await page.evaluate(() => window.localStorage.getItem("up.next.token"))).toBe(SESSION);
    expect(problems).toEqual([]);
  });

  test("phone: number, texted code, then a name for a new account, then the messenger (up-phone)", async ({ context, page }) => {
    const mock = await signInMock(context, { displayName: null });
    const problems = watch(page);
    await page.goto("/login");
    await page.getByTestId("welcome-start").click();
    await expect(page.getByRole("heading", { name: "Enter your phone number" })).toBeVisible();
    await expect(page.getByTestId("phone-input")).toBeFocused();

    // A UK number typed the national way, with its trunk 0.
    await page.getByTestId("phone-country").selectOption("GB");
    await expect(page.getByTestId("phone-dial")).toHaveText("+44");
    await page.getByTestId("phone-input").fill("12");
    await page.getByTestId("phone-next").click();
    await expect(page.getByTestId("phone-error")).toContainText("doesn't look like a mobile number");
    expect(mock.phoneStarts).toHaveLength(0);
    await page.getByTestId("phone-input").fill("07700 900123");
    await shot(page, "phone-step");
    await page.getByTestId("phone-next").click();

    await expect(page.getByRole("heading", { name: "Verify your number" })).toBeVisible();
    expect(mock.phoneStarts).toEqual([{ phone: "+447700900123" }]);
    await expect(page.getByTestId("code-email")).toHaveText("+44 7700 900123");
    await expect(page.getByTestId("debug-code")).toContainText(CODE);
    await shot(page, "phone-code-step");

    // A wrong code, then the right one; a new number goes to the name step.
    await pasteInto(page, 1, "111111");
    await expect(page.getByTestId("code-error")).toContainText("That code isn't right");
    await pasteInto(page, 1, CODE);
    await expect(page.getByRole("heading", { name: "Profile info" })).toBeVisible();
    await page.getByTestId("name-input").fill("Asha Rao");
    await page.getByTestId("name-next").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    expect(mock.phoneVerifies).toEqual([
      { challengeId: "chl_p1", code: "111111" },
      { challengeId: "chl_p1", code: CODE },
      { challengeId: "chl_p1", code: CODE, displayName: "Asha Rao" },
    ]);
    expect(await page.evaluate(() => window.localStorage.getItem("up.next.token"))).toBe(SESSION);
    expect(problems).toEqual([]);
  });

  test("phone: a known number goes straight in, and phone-only hides the email link (up-phone)", async ({ context, page }) => {
    const mock = await signInMock(context, { knownNumber: true, methods: ["phone"] });
    const problems = watch(page);
    await page.goto("/login");
    await page.getByTestId("welcome-start").click();
    await expect(page.getByRole("heading", { name: "Enter your phone number" })).toBeVisible();
    await expect(page.getByTestId("use-email")).toHaveCount(0);
    await page.getByTestId("phone-country").selectOption("US");
    // A number typed with its own + wins over the country picker.
    await page.getByTestId("phone-input").fill("+44 7700 900123");
    await page.getByTestId("phone-next").click();
    await expect(page.getByRole("heading", { name: "Verify your number" })).toBeVisible();
    expect(mock.phoneStarts).toEqual([{ phone: "+447700900123" }]);

    // "Wrong number?" goes back with the number kept.
    await page.getByTestId("wrong-number").click();
    await expect(page.getByTestId("phone-input")).toHaveValue("+44 7700 900123");
    await page.getByTestId("phone-next").click();
    await pasteInto(page, 1, CODE);
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    expect(mock.phoneVerifies.map((v) => v.displayName)).toEqual([undefined]);
    expect(problems).toEqual([]);
  });

  test("an invitation, Join and Decline", async ({ context, page }) => {
    const api = new MockApi({
      directory: true,
      organizations: [],
      myInvitations: [
        { id: "inv_1", organization: { id: ORG_ID, name: "Harbour Street" }, role: "viewer", invitedBy: { displayName: "Chiara Bianchi" }, expiresAt: "2026-12-17T10:00:00.000Z" },
      ],
    });
    await api.install(context);
    await api.signIn(context);
    await page.goto("/onboarding");
    const card = page.getByTestId("pending-invitation");
    await expect(card).toContainText("Chiara Bianchi invited you to Harbour Street");
    await expect(card.getByTestId("invitation-join")).toBeVisible();
    await expect(card.getByTestId("invitation-decline")).toBeVisible();
    await expect(page.getByTestId("create-workspace")).toBeVisible();
    await shot(page, "invitation-phone");
  });
});

test.describe("sign-in at 1280 px", () => {
  test.use({ viewport: DESKTOP });

  test("the welcome card sits beside how to use Up on this computer; typing the code advances and submits", async ({ context, page }) => {
    const mock = await signInMock(context);
    const problems = watch(page);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome to Up" })).toBeVisible();
    await expect(page.getByTestId("how-to-panel")).toBeVisible();
    await expect(page.getByRole("heading", { name: "How to use Up on this computer" })).toBeVisible();
    await expect(page.getByText(/bearer/i)).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await shot(page, "welcome-desktop-light");

    await toCode(page);
    await shot(page, "code-step-desktop");

    // A wrong code, typed: each digit moves to the next box; the sixth submits.
    await digit(page, 1).focus();
    await page.keyboard.type("11111");
    await expect(digit(page, 6)).toBeFocused();
    await expect(page.getByTestId("code-error")).toHaveCount(0);
    // Backspace on an empty box steps back and clears the one before.
    await page.keyboard.press("Backspace");
    await expect(digit(page, 5)).toBeFocused();
    await expect(digit(page, 5)).toHaveValue("");
    await page.keyboard.type("12");
    await expect.poll(() => mock.completes.length).toBe(1);
    expect(mock.completes[0]!.code).toBe("111112");
    await expect(page.getByTestId("code-error")).toContainText("That code isn't right");
    // The boxes are cleared for another go, and focus is back on the first.
    for (let n = 1; n <= 6; n += 1) await expect(digit(page, n)).toHaveValue("");
    await expect(digit(page, 1)).toBeFocused();

    // The right code: auto-submits on the sixth digit; a named account goes straight in.
    await page.keyboard.type(CODE);
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    expect(mock.completes.map((c) => c.code)).toEqual(["111112", CODE]);
    expect(mock.api.calls("PATCH", /^\/v1\/auth\/profile$/).filter((r) => "displayName" in ((r.body ?? {}) as object))).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("resend waits 30 seconds, then sends a new code", async ({ context, page }) => {
    await page.clock.install();
    const mock = await signInMock(context);
    await toCode(page);
    // Stop the clock so a slow engine (WebKit) does not drift between looks.
    await page.clock.pauseAt(Date.now() + 500);
    await expect(page.getByTestId("resend-countdown")).toContainText(/0:(30|29)/);
    await expect(page.getByTestId("resend-code")).toHaveCount(0);
    await page.clock.fastForward(12_000);
    await expect(page.getByTestId("resend-countdown")).toContainText(/0:(18|17)/);
    await page.clock.fastForward(19_000);
    await expect(page.getByTestId("resend-code")).toBeVisible();
    await page.getByTestId("resend-code").click();
    await expect(page.getByTestId("code-notice")).toHaveText("We sent a new code to asha@example.com.");
    await expect(page.getByTestId("resend-countdown")).toContainText(/0:(30|29)/);
    expect(mock.starts).toHaveLength(2);

    // "Wrong email?" goes back with the address kept.
    await page.getByTestId("wrong-email").click();
    await expect(page.getByTestId("email-input")).toHaveValue("asha@example.com");
  });

  test("no test code is shown when the API does not return one", async ({ context, page }) => {
    await signInMock(context, { debugCode: false });
    await toCode(page);
    await expect(page.getByTestId("resend-countdown")).toBeVisible();
    await expect(page.getByTestId("debug-code")).toHaveCount(0);
    await expect(page.getByText("Test environment")).toHaveCount(0);
  });

  test("the test code, when returned, can be dismissed", async ({ context, page }) => {
    await signInMock(context);
    await toCode(page);
    await expect(page.getByTestId("debug-code")).toBeVisible();
    await page.getByRole("button", { name: "Dismiss test code" }).click();
    await expect(page.getByTestId("debug-code")).toHaveCount(0);
  });

  test("an invitation link shows who invited you, and where", async ({ context, page }) => {
    const api = new MockApi({
      directory: true,
      organizations: [],
      myInvitations: [
        { id: "inv_1", organization: { id: ORG_ID, name: "Harbour Street" }, role: "viewer", invitedBy: { displayName: "Chiara Bianchi" }, expiresAt: "2026-12-17T10:00:00.000Z" },
      ],
    });
    await api.install(context);
    await api.signIn(context);
    await page.goto(`/join#org=${ORG_ID}&token=${"cd".repeat(32)}`);
    await expect(page.getByTestId("join-title")).toHaveText("Chiara Bianchi invited you to Harbour Street");
    await expect(page.getByTestId("join-accept")).toHaveText("Join");
    await shot(page, "invitation-desktop");

    // The same invitation waits on the onboarding screen, beside "Start a workspace".
    await page.goto("/onboarding");
    await expect(page.getByTestId("pending-invitation")).toContainText("Chiara Bianchi invited you to Harbour Street");
    await shot(page, "onboarding-desktop");
  });
});

test.describe("sign-in at 1280 px, dark", () => {
  test.use({ viewport: DESKTOP, colorScheme: "dark" });

  test("the welcome screen and the code step follow the system's dark theme", async ({ context, page }) => {
    await signInMock(context);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome to Up" })).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await shot(page, "welcome-desktop-dark");
    await toCode(page);
    await shot(page, "code-step-desktop-dark");
  });
});

test.describe("sign-in at 390 px, dark", () => {
  test.use({ viewport: PHONE, hasTouch: true, colorScheme: "dark" });

  test("the welcome screen in the dark", async ({ context, page }) => {
    await signInMock(context);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome to Up" })).toBeVisible();
    await shot(page, "welcome-phone-dark");
  });
});
