import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

// up-reach RC-4: axe with the WCAG 2.0, 2.1 and 2.2 A and AA rule sets.
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe's violations on the page as it is now, as short lines a failure can be read from. An empty list is a pass. */
export async function violations(page: Page, within?: string): Promise<string[]> {
  // `within`: only that part of the page. An open menu or dialog hides the rest of the page from
  // assistive technology while it is open; what is behind it is scanned when it is closed.
  if (within) await settled(page, within);
  const builder = new AxeBuilder({ page }).withTags(WCAG);
  const results = await (within ? builder.include(within) : builder).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id} (${violation.impact}): ${node.target.join(" ")} — ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`),
  );
}

/**
 * Wait until what is at `selector` has stopped animating and is fully drawn. A menu or dialog
 * fades in; scanned mid-fade, its text is measured at a colour it only passes through, and axe
 * reports a contrast the finished menu does not have.
 */
async function settled(page: Page, selector: string): Promise<void> {
  await page.waitForFunction(async (target) => {
    const element = document.querySelector(target);
    if (!element) return false;
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)));
    let node: Element | null = element;
    while (node) {
      if (Number(getComputedStyle(node).opacity) < 1) return false;
      node = node.parentElement;
    }
    return element.getAnimations({ subtree: true }).every((animation) => animation.playState !== "running");
  }, selector);
}
