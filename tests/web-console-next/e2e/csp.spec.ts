import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";

// up-hardening HD-1: every page is served under a strict Content-Security-
// Policy, and the app works under it — signing in, the shell, a chat both
// ways, and the crypto Worker's WebAssembly — without a single violation.

function violations(page: Page): string[] {
  const seen: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to (load|execute|apply|connect|compile|create)/i.test(message.text())) {
      seen.push(message.text());
    }
  });
  return seen;
}

test("pages carry a strict policy with a fresh nonce on every response", async ({ request }) => {
  const policies: string[] = [];
  for (const path of ["/login", "/", "/join"]) {
    const response = await request.get(path);
    const policy = response.headers()["content-security-policy"];
    expect(policy, path).toBeTruthy();
    policies.push(policy!);
    const script = policy!.split(";").find((d) => d.trim().startsWith("script-src"))!;
    expect(script).toMatch(/'nonce-[A-Za-z0-9+/=]{22,}'/);
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toMatch(/'unsafe-eval'/);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    // Every inline script the page carries has this response's nonce.
    const nonce = /'nonce-([^']+)'/.exec(script)![1]!;
    const html = await response.text();
    for (const tag of html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) ?? []) {
      expect(tag, `${path}: ${tag}`).toContain(`nonce="${nonce}"`);
    }
  }
  const nonces = policies.map((p) => /'nonce-([^']+)'/.exec(p)![1]);
  expect(new Set(nonces).size).toBe(nonces.length);
});

test("two members chat under the policy with no violation", async ({ browser }) => {
  const network = new FakeUpNetwork();
  const people = [ASHA, BEN];
  const pages: Page[] = [];
  const seen: string[][] = [];
  for (const person of people) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await network.install(context, person);
    const page = await context.newPage();
    seen.push(violations(page));
    pages.push(page);
    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await expect(page.getByTestId("messenger-shell")).toBeVisible();
  }
  const [asha, ben] = pages as [Page, Page];
  await asha.getByTestId("new-chat").click();
  await asha.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: BEN.displayName! }).click();
  await expect(asha.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await asha.getByTestId("composer-input").fill("Under a strict policy");
  await asha.getByTestId("composer-input").press("Enter");
  await expect(ben.getByTestId("chat-row").filter({ hasText: ASHA.displayName! })).toBeVisible({ timeout: 15_000 });
  await ben.getByTestId("chat-row").filter({ hasText: ASHA.displayName! }).click();
  await expect(ben.getByTestId("bubble").filter({ hasText: "Under a strict policy" })).toBeVisible();
  expect(seen.flat()).toEqual([]);
});
