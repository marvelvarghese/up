import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEGAL, SERVER_STORES } from "@web-console-next/lib/legal";

// up-launch LN-3: the privacy policy lists exactly what the server stores.
// The list is rendered from SERVER_STORES; this holds it to the retention
// page (itself held to the migrations by account-deletion.test.ts), so a
// new table cannot reach the database without reaching the policy.

const here = path.dirname(fileURLToPath(import.meta.url));
const retention = readFileSync(path.join(here, "../../../specs/epics/up-launch/retention.md"), "utf8");

/** The person-data part of the retention page: everything before the platform tables Up does not use. */
const personData = retention.slice(0, retention.indexOf("### Platform tables Up does not use"));

/** Every table named in the first column of a row in the person-data part. */
const retainedTables = new Set(
  personData
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) => [...line.split("|")[1]!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!)),
);

const policyTables = SERVER_STORES.flatMap((section) => section.items.flatMap((item) => item.tables));

describe("LN-3 privacy policy", () => {
  it("reads the retention page", () => {
    expect(personData.length).toBeLessThan(retention.length);
    expect(retainedTables.size).toBeGreaterThan(20);
  });

  it("names every table the retention page lists, and none it does not", () => {
    const named = new Set(policyTables.filter((table) => !table.includes(":")));
    expect([...retainedTables].filter((table) => !named.has(table))).toEqual([]);
    expect([...named].filter((table) => !retainedTables.has(table))).toEqual([]);
  });

  it("names each table once", () => {
    expect(policyTables.length).toBe(new Set(policyTables).size);
  });

  it("covers what lives outside the database: Mailbox envelopes and attachments", () => {
    expect(personData).toContain("| Mailbox envelopes (Durable Object storage) |");
    expect(personData).toContain("| Attachments (R2, `up-attachments-<env>`) |");
    expect(policyTables).toEqual(expect.arrayContaining(["mailbox:envelopes", "r2:attachments"]));
  });

  it("calls every kind of message content it lists encrypted, as the no-plaintext test requires", () => {
    const content = SERVER_STORES.flatMap((s) => s.items).filter((item) =>
      item.tables.some((t) => ["messaging_status_items", "mailbox:envelopes", "r2:attachments"].includes(t)),
    );
    expect(content).toHaveLength(3);
    for (const item of content) expect(item.what.toLowerCase()).toContain("encrypted");
  });

  it("names the company, its country and a date", () => {
    expect(LEGAL.company).toBe("SourcePlane Technologies Pvt Ltd");
    expect(LEGAL.country).toBe("India");
    expect(LEGAL.contactEmail).toBe("marvel.varghese@sourceplane.ai");
    expect(LEGAL.effective).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
