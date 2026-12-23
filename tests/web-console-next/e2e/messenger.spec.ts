// Up in a real browser, against a mocked API: sign-in state → first run →
// the messenger shell. The crypto is the real thing (the WebAssembly module
// in its worker, the encrypted IndexedDB vault); only the server is played.
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { MockApi, ORG_ID, b64len, keySizes } from "./mock-api";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise, screenshot } from "./engine-noise";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(here, ".screenshots");
mkdirSync(SHOTS, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const HOME = "/w/harbour-street";

interface RegisterBody {
  registrationId: number;
  identityKey: string;
  name: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  kyberLastResortPreKey: { keyId: number; publicKey: string; signature: string };
  oneTimePreKeys: { keyId: number; publicKey: string }[];
  kyberOneTimePreKeys: { keyId: number; publicKey: string; signature: string }[];
  replaceIdentity?: boolean;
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
    // A route the server does not have yet answers 404 and the page falls
    // back; the browser still logs the failed fetch. Those two are expected.
    if (/\/v1\/(invitations\/mine|organizations\/[^/]+\/directory)$/.test(url)) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function shot(page: Page, name: string): Promise<void> {
  // Let fonts and the last transition settle so the picture is the resting state.
  await page.waitForTimeout(250);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

async function signedIn(context: BrowserContext, api: MockApi): Promise<void> {
  await api.install(context);
  await api.signIn(context);
}

/** Go through first run to the shell. */
async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

const registrations = (api: MockApi) => api.calls("POST", /\/devices$/);

test.describe("at 1280 px", () => {
  test.use({ viewport: DESKTOP });

  test("first run registers this browser once, then the shell lists the workspace's people", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    const problems = watch(page);

    // A signed-in member lands on the messenger, not the baseline console.
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });

    // One registration, with a full set of prekeys of the sizes libsignal makes.
    expect(registrations(api)).toHaveLength(1);
    const body = registrations(api)[0]!.body as RegisterBody;
    expect(body.oneTimePreKeys).toHaveLength(100);
    expect(body.kyberOneTimePreKeys).toHaveLength(100);
    expect(keySizes(body.oneTimePreKeys)).toEqual({ publicKey: [33], signature: [0] });
    expect(keySizes(body.kyberOneTimePreKeys)).toEqual({ publicKey: [1569], signature: [64] });
    expect(keySizes([body.signedPreKey])).toEqual({ publicKey: [33], signature: [64] });
    expect(keySizes([body.kyberLastResortPreKey])).toEqual({ publicKey: [1569], signature: [64] });
    expect(b64len(body.identityKey)).toBe(33);
    expect(body.registrationId).toBeGreaterThanOrEqual(1);
    expect(body.registrationId).toBeLessThanOrEqual(16380);
    // Whichever engine runs the suite (HD-2), the name is "<browser> on <system>".
    expect(body.name).toMatch(/^(Chrome|Firefox|Safari|Edge) on (macOS|Linux|Windows|Android|iPhone|iPad)$/);
    expect(body.replaceIdentity).toBeUndefined();
    const ids = [...body.oneTimePreKeys, ...body.kyberOneTimePreKeys].map((key) => key.keyId);
    expect(new Set(body.oneTimePreKeys.map((key) => key.keyId)).size).toBe(100);
    expect(new Set(body.kyberOneTimePreKeys.map((key) => key.keyId)).size).toBe(100);
    expect(ids.every((id) => id >= 1 && id <= 2147483647)).toBe(true);
    // Nothing private went up: the body has exactly the public fields.
    expect(Object.keys(body).sort()).toEqual(
      ["identityKey", "kyberLastResortPreKey", "kyberOneTimePreKeys", "name", "oneTimePreKeys", "registrationId", "signedPreKey"].sort(),
    );

    // The notice says the thing plainly.
    await expect(page.getByTestId("only-copy-warning")).toContainText("this browser is the only copy of your keys and your messages");
    await shot(page, "first-run-notice");
    await page.getByTestId("first-run-continue").click();

    // Two panes: the list about a third wide, the empty state beside it.
    await expect(page.getByTestId("messenger-shell")).toBeVisible();
    await expect(page.getByTestId("workspace-name")).toHaveText("Harbour Street");
    await expect(page.getByTestId("list-pane")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeVisible();
    const list = await page.getByTestId("list-pane").boundingBox();
    expect(list!.width / DESKTOP.width).toBeGreaterThan(0.28);
    expect(list!.width / DESKTOP.width).toBeLessThan(0.4);
    await expect(page.getByTestId("encryption-line")).toContainText("end-to-end encrypted");
    await expect(page.getByTestId("new-chat-fab")).toBeHidden();
    for (const chip of ["all", "unread", "groups"]) await expect(page.getByTestId(`filter-${chip}`)).toBeVisible();

    // No chats yet: the list says how to start one; the people are a search away.
    await expect(page.getByTestId("list-empty")).toContainText("No chats yet");
    await shot(page, "desktop-light-empty");
    const rows = page.getByTestId("chat-row");
    await page.getByTestId("chat-search").fill("chi");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Chiara Bianchi");
    await page.getByTestId("chat-search").fill("asha");
    await expect(page.getByTestId("list-empty")).toContainText("No one matches"); // not the member themself
    await page.getByTestId("chat-search").fill("");
    await page.getByTestId("filter-unread").click();
    await expect(page.getByTestId("list-empty")).toContainText("No unread chats");
    await page.getByTestId("filter-all").click();

    // New chat lists the workspace's other people, by name.
    await page.getByTestId("new-chat").click();
    const people = page.getByTestId("new-chat-dialog").getByTestId("chat-row");
    await expect(people).toHaveCount(4);
    await expect(people).toContainText(["Ben Okafor", "Chiara Bianchi", "Dmitri Volkov", "elif.kaya"]);
    await people.filter({ hasText: "Ben Okafor" }).click();

    // A person: header, the encryption notice, an empty thread, a composer that works.
    await expect(page).toHaveURL(/\/c\/usr_000000000000000000000000000000b1$/);
    await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
    await expect(page.getByTestId("encryption-notice")).toContainText("Only people in this chat can read them");
    await expect(page.getByTestId("composer-input")).toBeEnabled();
    await expect(page.getByTestId("bubble")).toHaveCount(0);
    await expect(page.getByTestId("back")).toBeHidden();
    expect(api.calls("POST", /\/conversations$/)).toHaveLength(1);

    // The top-up asked for the counts and, with 100 of each, uploaded nothing.
    expect(api.calls("GET", /\/prekeys\/count$/).length).toBeGreaterThanOrEqual(1);
    expect(api.calls("PUT", /\/prekeys$/)).toHaveLength(0);

    // Settings, from the avatar.
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-menu")).toBeVisible();
    await expect(page.getByTestId("profile-email")).toHaveValue("asha@example.com");

    await page.getByTestId("settings-link-devices").click();
    await expect(page.getByTestId("device-row")).toHaveCount(1);
    await expect(page.getByTestId("device-row")).toHaveAttribute("data-current", "true");
    await expect(page.getByTestId("device-row")).toContainText("This device");
    await expect(page.getByTestId("devices-notice")).toContainText("only copy");
    await shot(page, "settings-devices");

    await page.getByTestId("settings-link-workspace").click();
    await expect(page.getByTestId("workspace-person")).toHaveCount(5);

    await page.getByTestId("settings-link-about").click();
    await expect(page.getByTestId("about-product")).toHaveText("Up");
    await expect(page.getByTestId("about-libsignal")).toHaveText("v0.109.2");
    const sums = readFileSync(path.join(here, "../../../packages/crypto/pkg/SHA256SUMS"), "utf8");
    const wasmDigest = /^([0-9a-f]{64})\s+up_crypto_bg\.wasm$/m.exec(sums)![1]!;
    await expect(page.getByTestId("about-module-digest")).toHaveText(wasmDigest);
    await expect(page.getByTestId("licence-link")).toContainText("GNU Affero General Public License");
    // The source link is the repository, at the commit when the build knows it.
    const source = await page.getByTestId("source-link").getAttribute("href");
    const build = (await page.getByTestId("about-build").textContent())!.trim();
    if (/^[0-9a-f]{12}$/.test(build)) {
      expect(source).toMatch(new RegExp(`^https://github\\.com/marvelvarghese/up/tree/${build}[0-9a-f]{28}$`));
    } else {
      expect(build).toContain("Unknown");
      expect(source).toBe("https://github.com/marvelvarghese/up");
    }
    await shot(page, "settings-about");

    // Dark.
    await page.getByTestId("settings-link-appearance").click();
    await page.getByTestId("theme-dark").click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByTestId("settings-back").click();
    await page.goto(`${HOME}/c/usr_000000000000000000000000000000c2`);
    await expect(page.getByTestId("conversation-name")).toHaveText("Chiara Bianchi");
    await shot(page, "desktop-dark");

    // A reload is the same device: no second registration, no notice again.
    await page.reload();
    await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-name")).toHaveText("Chiara Bianchi");
    expect(registrations(api)).toHaveLength(1);

    expect(api.blocked).toEqual([]);
    expect(api.unhandled).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("panic wipe (MS-11): three taps on the mark and nothing readable is left on reopen", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    // Signed in once, by hand: the usual init script would sign the page in again after the wipe.
    await api.install(context);
    await page.goto("/login");
    await page.evaluate(() => window.localStorage.setItem("up.next.token", "e2e-mock-session"));
    await enter(page);
    // The message store opens a moment after the shell shows (later in WebKit): wait for both databases.
    const databases = () => page.evaluate(async () => ((await indexedDB.databases?.()) ?? []).map((d) => d.name));
    await expect.poll(databases, { timeout: 15_000 }).toContain("up-crypto");
    await expect
      .poll(async () => (await databases()).some((name) => name?.startsWith("up-messages.")), { timeout: 15_000 })
      .toBe(true);
    // HD-10: the attachments waiting to be uploaded have a database of their own; it goes too.
    await expect
      .poll(async () => (await databases()).some((name) => name?.startsWith("up-media.")), { timeout: 15_000 })
      .toBe(true);

    await page.getByTestId("open-settings").click();
    await page.getByTestId("settings-link-about").click();
    const mark = page.getByTestId("panic-mark");
    await mark.click();
    await mark.click();
    await mark.click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });

    // Reopen: no keys, no history, no token; signed out (the landing page, not the messenger).
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expect(page).not.toHaveURL(/\/w\//);
    await expect(page.getByTestId("messenger-shell")).toHaveCount(0);
    const after = await page.evaluate(async () => ({
      databases: ((await indexedDB.databases?.()) ?? []).map((d) => d.name),
      stored: localStorage.length,
      caches: typeof caches === "undefined" ? 0 : (await caches.keys()).length,
    }));
    expect(after.databases.filter((name) => name === "up-crypto" || name?.startsWith("up-messages.") || name?.startsWith("up-media."))).toEqual([]);
    expect(after.stored).toBe(0);
    expect(after.caches).toBe(0);
  });

  test("the server's device number becomes the device's address, and low keys are topped back up to 100", async ({ context, page }) => {
    const api = new MockApi({ directory: true, deviceNumber: 5 });
    await signedIn(context, api);
    await enter(page);
    expect(api.calls("PUT", /\/prekeys$/)).toHaveLength(0);

    // Sessions were started with this device: the server is down to a few keys.
    api.devices[0]!.oneTime = 12;
    api.devices[0]!.kyberOneTime = 40;
    await page.reload();
    await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => api.calls("PUT", /\/prekeys$/).length).toBe(1);
    const upload = api.calls("PUT", /\/prekeys$/)[0]!.body as {
      oneTimePreKeys: { publicKey: string }[];
      kyberOneTimePreKeys: { publicKey: string; signature: string }[];
      signedPreKey?: unknown;
    };
    expect(upload.oneTimePreKeys).toHaveLength(88);
    expect(upload.kyberOneTimePreKeys).toHaveLength(60);
    expect(keySizes(upload.oneTimePreKeys).publicKey).toEqual([33]);
    expect(keySizes(upload.kyberOneTimePreKeys)).toEqual({ publicKey: [1569], signature: [64] });
    expect(upload.signedPreKey).toBeUndefined();
    await expect.poll(() => api.devices[0]).toMatchObject({ oneTime: 100, kyberOneTime: 100 });

    // At 20 of each nothing is uploaded: the mark is "fewer than 20".
    api.devices[0]!.oneTime = 20;
    api.devices[0]!.kyberOneTime = 20;
    const counted = api.calls("GET", /\/prekeys\/count$/).length;
    await page.reload();
    await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => api.calls("GET", /\/prekeys\/count$/).length).toBeGreaterThan(counted);
    expect(api.calls("PUT", /\/prekeys$/)).toHaveLength(1);
    expect(registrations(api)).toHaveLength(1);
  });

  test("a member with a device elsewhere is told, and can start over here", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    const other = api.seedOtherDevice();
    await signedIn(context, api);

    await page.goto("/");
    await expect(page.getByTestId("device-state")).toHaveAttribute("data-status", "identity_mismatch", { timeout: 30_000 });
    await expect(page.getByTestId("device-state")).toContainText("You already use Up somewhere else");
    // Known from the device list: nothing was generated or sent yet.
    expect(registrations(api)).toHaveLength(0);
    await shot(page, "identity-mismatch");

    await page.getByTestId("start-over").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Your other devices will be signed out of this workspace");
    await expect(dialog).toContainText("can no longer be read");
    expect(registrations(api)).toHaveLength(0);
    await dialog.getByRole("button", { name: "Start over" }).click();

    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    expect(registrations(api)).toHaveLength(1);
    expect((registrations(api)[0]!.body as RegisterBody).replaceIdentity).toBe(true);
    expect(other.revokedAt).not.toBeNull();
  });

  test("a browser whose device was revoked says so, and can register again", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await enter(page);
    const first = registrations(api)[0]!.body as RegisterBody;

    // Signed out from somewhere else.
    api.devices[0]!.revokedAt = "2026-12-10T11:00:00.000Z";
    await page.reload();
    await expect(page.getByTestId("device-state")).toHaveAttribute("data-status", "revoked", { timeout: 30_000 });
    await expect(page.getByTestId("device-state")).toContainText("This browser was signed out");
    expect(registrations(api)).toHaveLength(1);

    await page.getByTestId("register-again").click();
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    expect(registrations(api)).toHaveLength(2);
    const second = registrations(api)[1]!.body as RegisterBody;
    // The same identity (nobody's safety number changes), fresh prekeys.
    expect(second.identityKey).toBe(first.identityKey);
    expect(second.signedPreKey.keyId).not.toBe(first.signedPreKey.keyId);
    expect(second.oneTimePreKeys).toHaveLength(100);
  });

  test("a second tab is told Up is open elsewhere, and can take over", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await enter(page);

    const second = await context.newPage();
    await second.goto(HOME);
    await expect(second.getByTestId("device-state")).toHaveAttribute("data-status", "locked", { timeout: 30_000 });
    await expect(second.getByTestId("device-state")).toContainText("Up is open in another tab");
    await shot(second, "second-tab");

    await second.getByTestId("use-here").click();
    await expect(second.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("device-state")).toHaveAttribute("data-status", "locked");
    await expect(page.getByTestId("device-state")).toContainText("Up moved to another tab");
    // The same device throughout.
    expect(registrations(api)).toHaveLength(1);
  });

  test("a window that cannot store keys says so", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await context.addInitScript(() => {
      // What a browser with site data blocked does.
      Object.defineProperty(window, "indexedDB", {
        configurable: true,
        get() {
          return {
            open() {
              throw new DOMException("The operation is insecure.", "SecurityError");
            },
          };
        },
      });
    });
    await page.goto("/");
    await expect(page.getByTestId("device-state")).toHaveAttribute("data-status", "no_storage", { timeout: 30_000 });
    await expect(page.getByTestId("device-state")).toContainText("This window can't keep your keys");
    expect(registrations(api)).toHaveLength(0);
    await shot(page, "no-storage");
  });

  test("the baseline console's navigation is gone", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await enter(page);

    // Nothing in the messenger leads to the console's pages.
    const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
    expect(hrefs.filter((href) => href.startsWith("/orgs") || href.startsWith("/account"))).toEqual([]);
    await page.getByTestId("overflow-menu").click();
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("Invite people");
    for (const gone of ["Projects", "Usage", "Webhooks", "Integrations", "API keys"]) {
      await expect(menu).not.toContainText(gone);
    }
    await page.keyboard.press("Escape");

    // Reached by its address, a console page has one way out and no sidebar.
    await page.goto("/orgs/harbour-street/settings/members");
    await expect(page.getByTestId("back-to-up")).toBeVisible();
    await expect(page.getByRole("link", { name: /Projects|Usage|Webhooks|API keys|Integrations/ })).toHaveCount(0);
    await page.getByTestId("back-to-up").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));

    // The old workspace home redirects to the messenger.
    await page.goto("/orgs/harbour-street");
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
  });

  test("without a directory the list falls back to the members API, and names what it cannot", async ({ context, page }) => {
    const api = new MockApi({ directory: false });
    await signedIn(context, api);
    await enter(page);
    await page.getByTestId("new-chat").click();
    const rows = page.getByTestId("new-chat-dialog").getByTestId("chat-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText(/Member [0-9A-F]{6}/);
    expect(api.calls("GET", /\/directory$/).length).toBeGreaterThanOrEqual(1);
    expect(api.calls("GET", /\/members$/).length).toBeGreaterThanOrEqual(1);
  });

  test("inviting sends an invitation as a member and shows the link when the server returns a token", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await enter(page);

    await page.getByTestId("overflow-menu").click();
    await page.getByTestId("menu-invite").click();
    await page.getByTestId("invite-by-email").click();
    await page.getByTestId("invite-email").fill("farah@example.com");
    await page.getByTestId("invite-submit").click();
    await expect(page.getByTestId("invite-sent")).toContainText("farah@example.com");
    expect(api.calls("POST", /\/invitations$/)[0]!.body).toEqual({ email: "farah@example.com", role: "viewer" });
    const link = await page.getByTestId("invite-link").inputValue();
    expect(link).toBe(`http://localhost:${new URL(page.url()).port}/join#org=${ORG_ID}&token=${"ab".repeat(32)}`);
  });
});

test.describe("phone numbers (up-phone PH-4)", () => {
  test.use({ viewport: DESKTOP });

  test("an invitation to a mobile number hands back its link to share", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await enter(page);
    await page.getByTestId("overflow-menu").click();
    await page.getByTestId("menu-invite").click();
    await page.getByTestId("invite-country").selectOption("GB");
    await page.getByTestId("invite-phone").fill("07700 900123");
    await page.getByTestId("invite-submit").click();
    await expect(page.getByTestId("invite-sent")).toContainText("+44 7700 900123");
    expect(api.calls("POST", /\/invitations$/)[0]!.body).toEqual({ phone: "+447700900123", role: "viewer" });
    await expect(page.getByTestId("invite-link")).toHaveValue(/\/join#org=/);
  });

  test("an account with no number is asked for one; Not now waits, and adding one carries on", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    api.user.phones = [];
    await signedIn(context, api);
    await page.goto("/");
    await expect(page.getByTestId("add-number-gate")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("add-number-skip").click();
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });

    // A new session asks again; this time the number is added.
    await page.evaluate(() => window.sessionStorage.clear());
    await page.reload();
    await expect(page.getByTestId("add-number-gate")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("phone-country").selectOption("GB");
    await page.getByTestId("phone-input").fill("07700 900123");
    await page.getByTestId("phone-next").click();
    await expect(page.getByRole("heading", { name: "Verify your number" })).toBeVisible();
    await page.getByTestId("code-digit-1").fill("482913");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    expect(api.calls("POST", /\/v1\/auth\/phone\/add\/verify$/)[0]!.body).toEqual({ challengeId: "chl_add", code: "482913" });
  });
});

test.describe("phone only (up-phone PH-5)", () => {
  test.use({ viewport: DESKTOP });

  test("an account with no number can't skip adding one", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    api.user.phones = [];
    api.methods = ["phone"];
    await signedIn(context, api);
    await page.goto("/");
    await expect(page.getByTestId("add-number-gate")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Up signs you in with your mobile number now.")).toBeVisible();
    await expect(page.getByTestId("add-number-skip")).toHaveCount(0);
    await expect(page.getByTestId("messenger-shell")).toHaveCount(0);
  });
});

test.describe("a new account", () => {
  test.use({ viewport: DESKTOP });

  test("starts a workspace and lands in the messenger", async ({ context, page }) => {
    const api = new MockApi({ directory: true, organizations: [] });
    await signedIn(context, api);
    await page.goto("/");
    await expect(page).toHaveURL(/\/onboarding$/);
    await page.getByTestId("workspace-name-input").fill("Harbour Street");
    await page.getByTestId("create-workspace").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    expect(api.calls("POST", /^\/v1\/organizations$/)[0]!.body).toEqual({ name: "Harbour Street" });
    await page.getByTestId("first-run-continue").click();
    await expect(page.getByTestId("list-empty")).toContainText("Nobody else is here yet");
  });

  test("an invitation link joins the workspace and ends in the messenger", async ({ context, page }) => {
    const api = new MockApi({ directory: true, organizations: [] });
    await signedIn(context, api);
    // The link is opened; accepting makes the account a member.
    await page.goto(`/join#org=${ORG_ID}&token=${"cd".repeat(32)}`);
    await expect(page.getByTestId("join-accept")).toBeVisible();
    // The token is no longer in the address bar.
    expect(page.url()).not.toContain("token");
    await context.route(/\/invitations\/accept$/, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      api.organizations.push({ id: ORG_ID, name: "Harbour Street", slug: "harbour-street", createdAt: "2026-11-01T09:00:00.000Z" });
      api.requests.push({ method: "POST", path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
      await route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
        body: JSON.stringify({ data: { invitation: {}, membership: {} }, meta: { requestId: "req_e2e", cursor: null } }),
      });
    });
    await page.getByTestId("join-accept").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    expect(api.calls("POST", /\/invitations\/accept$/)[0]!.body).toEqual({ token: "cd".repeat(32) });
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  });
});

test.describe("at 390 px", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test("the list and the detail are separate screens, with a working back arrow", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    const problems = watch(page);
    await enter(page);
    expect(registrations(api)).toHaveLength(1);

    // The list first, alone, with the new-chat button bottom right, above the tab bar (UP7).
    await expect(page.getByTestId("list-pane")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeHidden();
    const fab = page.getByTestId("new-chat-fab");
    await expect(fab).toBeVisible();
    const box = (await fab.boundingBox())!;
    expect(box.x + box.width).toBeGreaterThan(PHONE.width - 40);
    const tabs = (await page.getByTestId("tab-bar").boundingBox())!;
    expect(tabs.y + tabs.height).toBeGreaterThan(PHONE.height - 2);
    expect(box.y + box.height).toBeLessThan(tabs.y);
    expect(box.y + box.height).toBeGreaterThan(tabs.y - 40);
    expect(Math.abs(box.width - box.height)).toBeLessThan(1);
    // The bottom tab bar (UP7, UP-23): Chats, Status and Settings, drawn as the platform draws its own.
    await expect(page.getByTestId("tab-bar").getByRole("link")).toHaveText(["Chats", "Status", "Settings"]);
    const appleUserAgent = /iPhone|iPad|iPod|Macintosh/.test(await page.evaluate(() => navigator.userAgent));
    await expect(page.getByTestId("tab-bar")).toHaveAttribute("data-style", appleUserAgent ? "ios" : "android");
    await expect(page.getByTestId("tab-chats")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("list-empty")).toContainText("No chats yet");
    await shot(page, "phone-list");

    // A person: the detail takes the screen, with a back arrow.
    await fab.click();
    await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
    await expect(page.getByTestId("detail-pane")).toBeVisible();
    await expect(page.getByTestId("list-pane")).toBeHidden();
    await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
    await expect(page.getByTestId("back")).toBeVisible();
    await expect(page.getByTestId("composer")).toBeVisible();
    await shot(page, "phone-detail");

    await page.getByTestId("back").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}$`));
    await expect(page.getByTestId("list-pane")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeHidden();

    // The browser's own back and forward agree with the arrow.
    await page.goBack();
    await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
    await page.getByTestId("back").click();
    await expect(page.getByTestId("list-pane")).toBeVisible();

    // New chat, from the round button.
    await fab.click();
    await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Dmitri Volkov" }).click();
    await expect(page.getByTestId("conversation-name")).toHaveText("Dmitri Volkov");
    await page.getByTestId("back").click();

    // Settings: the menu is a screen, each section another.
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-menu")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeHidden();
    await shot(page, "phone-settings");
    await page.getByTestId("settings-link-about").click();
    await expect(page.getByTestId("settings-about")).toBeVisible();
    await expect(page.getByTestId("list-pane")).toBeHidden();
    await expect(page.getByTestId("about-libsignal")).toHaveText("v0.109.2");
    await shot(page, "phone-about");
    await page.getByTestId("back").click();
    await expect(page.getByTestId("settings-menu")).toBeVisible();
    // Settings as the platform draws its own (UP-24): headed groups, no cards.
    await expect(page.getByTestId("settings-menu")).toHaveAttribute("data-style", appleUserAgent ? "ios" : "android");
    await expect(page.getByTestId("settings-menu").getByRole("heading", { level: 2 })).toHaveText(["Account", "Chats and people", "App"]);
    // On a phone, Settings is a tab (UP-23): no back arrow, the tab bar instead.
    await expect(page.getByTestId("settings-back")).toBeHidden();
    await expect(page.getByTestId("tab-settings")).toHaveAttribute("aria-current", "page");
    await page.getByTestId("tab-chats").click();
    await expect(page.getByTestId("chat-list")).toBeVisible();

    // Nothing overflows the phone sideways.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  });

  test("640 px is still a phone; 641 px has two panes", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await signedIn(context, api);
    await page.setViewportSize({ width: 640, height: 800 });
    await enter(page);
    await expect(page.getByTestId("list-pane")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeHidden();
    await page.setViewportSize({ width: 641, height: 800 });
    await expect(page.getByTestId("list-pane")).toBeVisible();
    await expect(page.getByTestId("detail-pane")).toBeVisible();
  });
});
