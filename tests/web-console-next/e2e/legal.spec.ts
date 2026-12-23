import { expect, test, type Page } from "@playwright/test";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

// up-launch LN-3: a visitor with no session sees the landing page, and the
// privacy policy and terms open without signing in, on a desk and a phone.

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // A click that beats a route prefetch: WebKit logs the fallback, as in chat.spec.ts.
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text()) || isCancelledPrefetch(message.text())) return;
    problems.push(`console: ${message.text()}`);
  });
  return problems;
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`at ${viewport.width} px a visitor sees the landing page, the privacy policy and the terms without signing in`, async ({ browser }) => {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const problems = watch(page);
    // Nothing behind the pages: a call to the API would mean a page needs a session.
    const apiCalls: string[] = [];
    await context.route("**/v1/**", (route) => {
      const url = route.request().url();
      // The sign-in page asks which sign-in providers and methods exist; nothing else may call the API.
      if (/\/v1\/auth\/oauth\/providers$/.test(url)) {
        return route.fulfill({ json: { data: { providers: [] }, meta: { requestId: "req_e2e" } } });
      }
      if (/\/v1\/auth\/methods$/.test(url)) {
        return route.fulfill({ json: { data: { methods: ["phone", "email", "oauth"] }, meta: { requestId: "req_e2e" } } });
      }
      apiCalls.push(url);
      return route.abort();
    });

    await page.goto("/");
    await expect(page.getByTestId("landing-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toContainText("encrypted from end to end");
    await expect(page.getByRole("heading", { name: "How the encryption works" })).toBeVisible();
    await expect(page).toHaveURL(/\/$/);

    await page.getByRole("link", { name: "privacy policy" }).click();
    await expect(page.getByTestId("privacy-page")).toBeVisible();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByText("SourcePlane Technologies Pvt Ltd").first()).toBeVisible();
    await expect(page.getByTestId("legal-contact").first()).toHaveAttribute("href", "mailto:marvel.varghese@sourceplane.ai");
    // Every kind of stored data is a row, rendered from the list legal.test.ts holds to the retention page.
    expect(await page.getByTestId("privacy-server-stores").locator("tbody tr").count()).toBeGreaterThanOrEqual(20);

    await page.getByRole("link", { name: "Terms", exact: true }).first().click();
    await expect(page.getByTestId("terms-page")).toBeVisible();
    await expect(page.getByText("governed by the laws of India")).toBeVisible();

    await page.getByRole("link", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("link", { name: "Privacy" })).toBeVisible();

    // Opened directly, too.
    for (const [path, id] of [["/privacy", "privacy-page"], ["/terms", "terms-page"]] as const) {
      await page.goto(path);
      await expect(page.getByTestId(id)).toBeVisible();
    }

    expect(apiCalls).toEqual([]);
    expect(problems).toEqual([]);
    await context.close();
  });
}
