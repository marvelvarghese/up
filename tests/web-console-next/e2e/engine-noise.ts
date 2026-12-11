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
