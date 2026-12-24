import type { Page, PageScreenshotOptions } from "@playwright/test";

// HD-2: before every screenshot Playwright's WebKit driver appends a bare
// <style>body {}</style> to line animations up (screenshotter.ts,
// shouldToggleStyleSheetToSyncAnimations). It has no nonce, so WebKit logs
// "Refused to apply a stylesheet" under the app's strict policy. Chromium and
// Firefox let Playwright's own code past the policy; WebKit does not.
//
// That refusal, and only that one, is ignored while a page is being
// photographed and for half a second after. A refused stylesheet at any other
// moment, or any other violation, still fails the test.

const capturingUntil = new WeakMap<Page, number>();
const GRACE_MS = 500;

export async function screenshot(page: Page, options: PageScreenshotOptions): Promise<void> {
  capturingUntil.set(page, Number.POSITIVE_INFINITY);
  try {
    await page.screenshot(options);
  } finally {
    capturingUntil.set(page, Date.now() + GRACE_MS);
  }
}

export function isScreenshotNoise(page: Page, text: string): boolean {
  const until = capturingUntil.get(page);
  return until !== undefined && Date.now() <= until && text.startsWith("Refused to apply a stylesheet");
}

// HD-2: WebKit rejects a fetch or script load that a navigation cancels with
// "<url> due to access control checks.", and when nothing awaits it any more
// that surfaces as a page error. Chromium cancels them silently. Real CORS
// failures produce the same text, so this is ignored only where the test goes
// on to show the page working; every spec here does.
export function isCancelledByNavigation(message: string): boolean {
  return / due to access control checks\.$/.test(message);
}

// up-mesh MS-6: Next.js prefetches the routes a page links to. When the page
// reloads or navigates while a prefetch is still loading its chunk, WebKit
// rejects the cancelled script load with "Load failed", and Next logs that it
// will fall back to a plain navigation for that route (it does, and the test
// goes on to use the page). Chromium cancels silently. Firefox logs the same
// line when a page reloads straight after a restore (up-media MD-7), with the
// error as an object, which Playwright prints as "JSHandle@object". Only that
// exact fallback message is ignored; a chunk that fails for any other reason
// still fails the test where the page stops working.
export function isCancelledPrefetch(text: string): boolean {
  return /^Failed to fetch RSC payload for \S+\. Falling back to browser navigation\. (?:TypeError: Load failed|JSHandle@object)$/.test(text);
}

// HD-10: the crypto module's WebAssembly is fetched as the page starts. When a
// test navigates or closes the page before that fetch ends, WebKit logs the
// cancelled fetch as a console error ("Fetch API cannot load <url> due to
// access control checks."), the console's form of the page error above;
// Chromium and Firefox cancel silently. Only that file's fetch is ignored: a
// page that goes on needing the module and did not get it fails its test at
// the first thing it tries to do, and a real cross-origin refusal of any
// other URL still fails here.
export function isCancelledModuleLoad(text: string): boolean {
  return /^Fetch API cannot load \S+\/up_crypto_bg\.wasm due to access control checks\.$/.test(text);
}
