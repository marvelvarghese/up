import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

// up-reach RC-4: axe with the WCAG 2.0, 2.1 and 2.2 A and AA rule sets.
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe's violations on the page as it is now, as short lines a failure can be read from. An empty list is a pass. */
export async function violations(page: Page, within?: string): Promise<string[]> {
  // `within`: only that part of the page. An open menu or dialog hides the rest of the page from
  // assistive technology while it is open; what is behind it is scanned when it is closed.
  const builder = new AxeBuilder({ page }).withTags(WCAG);
  const results = await (within ? builder.include(within) : builder).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id} (${violation.impact}): ${node.target.join(" ")} — ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`),
  );
}
