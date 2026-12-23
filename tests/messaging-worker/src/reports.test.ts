// up-safety SF-2: a member reports another member to the workspace's owners.
// The report carries what the reporter chose to send from their own device;
// the owners, and only the owners, read and resolve it; it is kept 90 days.
import type { CreateReportResponse, ListReportsResponse, ResolveReportResponse } from "@saas/contracts/messaging";
import { REPORT_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingAccountRepository } from "@saas/db/messaging";
import { applyRetention } from "@saas/db/retention";
import { ALICE, BOB, CAROL, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, createHarness, json, type Harness } from "./helpers";

interface Envelope<T> {
  data: T;
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const reportsPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/reports`;
const reportPath = (id: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/reports/${id}`;
const DAY_MS = 86_400_000;

describe("reports (SF-2)", () => {
  let h: Harness;

  const rows = () => h.database.db.prepare("SELECT * FROM messaging_reports ORDER BY created_at, id").all() as Array<Record<string, unknown>>;
  const message = (text: string, at = "2026-12-20T10:00:00.000Z") => ({ senderUserId: DAVE, sentAt: at, text });

  async function report(by: string, body: Record<string, unknown>): Promise<Response> {
    return h.call("POST", reportsPath(), by, body);
  }

  async function listAs(who: string): Promise<ListReportsResponse["reports"]> {
    const res = await h.call("GET", reportsPath(), who);
    expect(res.status).toBe(200);
    return (await json<Envelope<ListReportsResponse>>(res)).data.reports;
  }

  beforeEach(() => {
    h = createHarness();
    // Alice owns workspace A; Bob and Dave are members of it; Carol is in workspace B only.
    h.directory.add(ORG_A, DAVE, "builder");
    h.env.REPORTS_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  afterEach(() => {
    h.close();
  });

  it("a member reports another member; the owners see the reason, the note and the attached messages", async () => {
    const res = await report(BOB, {
      reportedUserId: DAVE,
      reason: "harassment",
      note: "  He keeps writing after I asked him to stop.  ",
      messages: [message("first"), { ...message("second", "2026-12-20T11:00:00+01:00"), extra: "dropped" }],
    });
    expect(res.status).toBe(201);
    const created = (await json<Envelope<CreateReportResponse>>(res)).data.report;
    expect(created.id).toMatch(/^rpt_[0-9a-f]{32}$/);

    const seen = await listAs(ALICE);
    expect(seen).toEqual([
      {
        id: created.id,
        reporterUserId: BOB,
        reportedUserId: DAVE,
        reportedBotId: null,
        reportedBotUsername: null,
        reason: "harassment",
        note: "He keeps writing after I asked him to stop.",
        // Only sender, time and text are kept; the time is normalised.
        messages: [
          { senderUserId: DAVE, sentAt: "2026-12-20T10:00:00.000Z", text: "first" },
          { senderUserId: DAVE, sentAt: "2026-12-20T10:00:00.000Z", text: "second" },
        ],
        textUnavailable: false,
        state: "open",
        resolvedBy: null,
        resolvedAt: null,
        createdAt: created.createdAt,
      },
    ]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ org_id: ORG_A, reporter_user_id: BOB, reported_user_id: DAVE, state: "open" });
  });

  it("what the reporter wrote and attached is sealed at rest: the database holds none of it readable", async () => {
    await report(BOB, { reportedUserId: DAVE, reason: "harassment", note: "a private note", messages: [message("the quoted words")] });
    const row = rows()[0]!;
    expect(String(row.note)).toMatch(/^rs1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(String(row.evidence)).toMatch(/^rs1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    const dump = JSON.stringify(rows());
    for (const secret of ["a private note", "the quoted words", "quoted", "private"]) expect(dump).not.toContain(secret);
    // Sealed to its own report: one row's text does not open as another's.
    await report(BOB, { reportedUserId: DAVE, reason: "spam", note: "second note" });
    const [first, second] = rows();
    h.database.db.prepare("UPDATE messaging_reports SET note = ? WHERE id = ?").run(String(first!.note), String(second!.id));
    const seen = await listAs(ALICE);
    expect(seen.find((r) => r.reason === "spam")).toMatchObject({ note: "", textUnavailable: true });
    expect(seen.find((r) => r.reason === "harassment")).toMatchObject({ note: "a private note", textUnavailable: false });
  });

  it("without the key no report is stored; with another key the text is not shown and the report says so", async () => {
    await report(BOB, { reportedUserId: DAVE, reason: "spam", note: "kept", messages: [message("kept too")] });
    h.env.REPORTS_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(await listAs(ALICE)).toMatchObject([{ reason: "spam", note: "", messages: [], textUnavailable: true }]);
    for (const broken of [undefined, "", "not base64 !", Buffer.alloc(16).toString("base64")]) {
      if (broken === undefined) delete h.env.REPORTS_KEY;
      else h.env.REPORTS_KEY = broken;
      expect((await report(BOB, { reportedUserId: DAVE, reason: "spam" })).status).toBe(503);
    }
    expect(rows()).toHaveLength(1);
  });

  it("dismissing a report deletes its note and attached messages; acting on one keeps them until 90 days", async () => {
    const ids: string[] = [];
    for (const reason of ["spam", "harassment"]) {
      const res = await report(BOB, { reportedUserId: DAVE, reason, note: "words", messages: [message("quoted")] });
      ids.push((await json<Envelope<CreateReportResponse>>(res)).data.report.id);
    }
    const dismissed = await h.call("PATCH", reportPath(ids[0]!), ALICE, { state: "dismissed" });
    expect((await json<Envelope<ResolveReportResponse>>(dismissed)).data.report).toMatchObject({ state: "dismissed", note: "", messages: [], textUnavailable: false });
    await h.call("PATCH", reportPath(ids[1]!), ALICE, { state: "acted" });
    const byReason = Object.fromEntries(rows().map((row) => [row.reason, row]));
    expect(byReason.spam).toMatchObject({ state: "dismissed", note: "", evidence: "", reporter_user_id: BOB, reported_user_id: DAVE });
    expect(String(byReason.harassment!.evidence)).toMatch(/^rs1\./);
    expect((await listAs(ALICE)).find((r) => r.reason === "harassment")).toMatchObject({ note: "words", messages: [{ text: "quoted" }] });
  });

  it("a report needs nothing attached: a reason is enough", async () => {
    expect((await report(BOB, { reportedUserId: DAVE, reason: "spam" })).status).toBe(201);
    expect(await listAs(ALICE)).toMatchObject([{ reason: "spam", note: "", messages: [] }]);
  });

  it("a bot can be reported to the owners: an id and a username, a reason, no messages", async () => {
    const botId = `bot_${"b07".padStart(32, "0")}`;
    const res = await report(BOB, { reportedBotId: botId, reportedBotUsername: "spammy_bot", reason: "spam", note: "adverts" });
    expect(res.status).toBe(201);
    expect(await listAs(ALICE)).toMatchObject([
      { reporterUserId: BOB, reportedUserId: null, reportedBotId: botId, reportedBotUsername: "spammy_bot", reason: "spam", note: "adverts", messages: [] },
    ]);
    expect(rows()[0]).toMatchObject({ reported_user_id: null, reported_bot_id: botId, reported_bot_username: "spammy_bot" });
    // A person or a bot, never both; a bot needs its username; a bot report quotes no messages.
    const bad: Array<Record<string, unknown>> = [
      { reportedBotId: botId, reportedBotUsername: "spammy_bot", reportedUserId: DAVE, reason: "spam" },
      { reportedBotId: botId, reason: "spam" },
      { reportedBotId: "bot_1", reportedBotUsername: "spammy_bot", reason: "spam" },
      { reportedBotId: botId, reportedBotUsername: "no spaces allowed", reason: "spam" },
      { reportedBotId: botId, reportedBotUsername: "spammy_bot", reason: "spam", messages: [message("hi")] },
    ];
    for (const body of bad) expect([(await report(BOB, body)).status, body]).toEqual([422, body]);
    expect(rows()).toHaveLength(1);
    // An owner dismisses it like any other.
    const id = (await listAs(ALICE))[0]!.id;
    expect((await h.call("PATCH", reportPath(id), ALICE, { state: "dismissed" })).status).toBe(200);
  });

  it("only owners read the queue and resolve reports: another member gets 403, a stranger 404", async () => {
    const created = (await json<Envelope<CreateReportResponse>>(await report(BOB, { reportedUserId: DAVE, reason: "spam" }))).data.report;
    // The reporter cannot read the queue, nor can the reported person.
    for (const who of [BOB, DAVE]) {
      expect((await h.call("GET", reportsPath(), who)).status).toBe(403);
      expect((await h.call("PATCH", reportPath(created.id), who, { state: "dismissed" })).status).toBe(403);
    }
    // Carol owns another workspace: this one does not exist for her.
    expect((await h.call("GET", reportsPath(), CAROL)).status).toBe(404);
    expect((await h.call("PATCH", reportPath(created.id), CAROL, { state: "dismissed" })).status).toBe(404);
    // And her own workspace's queue does not show it, nor can she resolve it from there.
    const hers = await h.call("GET", reportsPath(ORG_B_PUBLIC), CAROL);
    expect((await json<Envelope<ListReportsResponse>>(hers)).data.reports).toEqual([]);
    expect((await h.call("PATCH", reportPath(created.id, ORG_B_PUBLIC), CAROL, { state: "dismissed" })).status).toBe(404);
    expect(rows()[0]).toMatchObject({ state: "open", resolved_by: null });
  });

  it("an owner dismisses a report or marks it acted on, once; open reports are listed first", async () => {
    const ids: string[] = [];
    for (const reason of ["spam", "harassment", "other"]) {
      const res = await h.call("POST", reportsPath(), BOB, { reportedUserId: DAVE, reason });
      ids.push((await json<Envelope<CreateReportResponse>>(res)).data.report.id);
    }
    h.database.db.prepare("UPDATE messaging_reports SET created_at = ? WHERE reason = 'spam'").run(new Date(Date.now() - 3 * 3600_000).toISOString());
    h.database.db.prepare("UPDATE messaging_reports SET created_at = ? WHERE reason = 'harassment'").run(new Date(Date.now() - 2 * 3600_000).toISOString());

    const dismissed = await h.call("PATCH", reportPath(ids[2]!), ALICE, { state: "dismissed" });
    expect(dismissed.status).toBe(200);
    expect((await json<Envelope<ResolveReportResponse>>(dismissed)).data.report).toMatchObject({ id: ids[2], state: "dismissed", resolvedBy: ALICE });
    expect((await h.call("PATCH", reportPath(ids[1]!), ALICE, { state: "acted" })).status).toBe(200);

    // A resolved report is not resolved again; nor is one that never existed.
    expect((await h.call("PATCH", reportPath(ids[2]!), ALICE, { state: "acted" })).status).toBe(404);
    expect((await h.call("PATCH", reportPath(`rpt_${"0".repeat(32)}`), ALICE, { state: "dismissed" })).status).toBe(404);
    expect((await h.call("PATCH", reportPath(ids[0]!), ALICE, { state: "open" })).status).toBe(422);

    expect((await listAs(ALICE)).map((r) => [r.reason, r.state])).toEqual([
      ["spam", "open"],
      ["other", "dismissed"],
      ["harassment", "acted"],
    ]);
  });

  it("refuses a report of yourself, of someone outside the workspace, and a malformed one", async () => {
    expect((await report(BOB, { reportedUserId: BOB, reason: "spam" })).status).toBe(422);
    expect((await report(BOB, { reportedUserId: CAROL, reason: "spam" })).status).toBe(404);
    expect((await report(CAROL, { reportedUserId: BOB, reason: "spam" })).status).toBe(404);
    const bad: Array<Record<string, unknown>> = [
      { reportedUserId: "not a member id", reason: "spam" },
      { reportedUserId: DAVE },
      { reportedUserId: DAVE, reason: "boring" },
      { reportedUserId: DAVE, reason: "spam", note: "x".repeat(REPORT_LIMITS.noteMax + 1) },
      { reportedUserId: DAVE, reason: "spam", messages: Array.from({ length: REPORT_LIMITS.evidenceMax + 1 }, () => message("m")) },
      { reportedUserId: DAVE, reason: "spam", messages: [message("x".repeat(REPORT_LIMITS.evidenceTextMax + 1))] },
      { reportedUserId: DAVE, reason: "spam", messages: [{ senderUserId: DAVE, sentAt: "yesterday", text: "m" }] },
      { reportedUserId: DAVE, reason: "spam", messages: [{ senderUserId: "not an id", sentAt: "2026-12-20T10:00:00.000Z", text: "m" }] },
      { reportedUserId: DAVE, reason: "spam", messages: [message("")] },
      { reportedUserId: DAVE, reason: "spam", messages: "all of them" },
    ];
    for (const body of bad) expect([(await report(BOB, body)).status, body]).toEqual([422, body]);
    expect(rows()).toEqual([]);
  });

  it("caps a member's open reports; a resolved one makes room", async () => {
    const insert = h.database.db.prepare(
      "INSERT INTO messaging_reports (id, org_id, reporter_user_id, reported_user_id, reason, created_at) VALUES (?, ?, ?, ?, 'spam', ?)",
    );
    for (let i = 0; i < REPORT_LIMITS.openPerReporter; i += 1) {
      insert.run(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, ORG_A, BOB, DAVE, new Date().toISOString());
    }
    expect((await report(BOB, { reportedUserId: DAVE, reason: "spam" })).status).toBe(422);
    // Someone else's reports are their own count.
    expect((await report(DAVE, { reportedUserId: BOB, reason: "spam" })).status).toBe(201);
    expect((await h.call("PATCH", reportPath(`rpt_00000000000040008000${"0".repeat(12)}`), ALICE, { state: "dismissed" })).status).toBe(200);
    expect((await report(BOB, { reportedUserId: DAVE, reason: "spam" })).status).toBe(201);
  });

  it("is kept 90 days: an older report is not listed, and the sweep deletes it whatever its state", async () => {
    for (const reason of ["spam", "harassment", "other"]) await report(BOB, { reportedUserId: DAVE, reason });
    const old = new Date(Date.now() - (REPORT_LIMITS.retentionDays + 1) * DAY_MS).toISOString();
    h.database.db.prepare("UPDATE messaging_reports SET created_at = ? WHERE reason IN ('spam', 'harassment')").run(old);
    h.database.db.prepare("UPDATE messaging_reports SET state = 'dismissed' WHERE reason = 'harassment'").run();

    expect((await listAs(ALICE)).map((r) => r.reason)).toEqual(["other"]);
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      expect((await applyRetention(executor, new Date())).messaging_reports).toBe(2);
    } finally {
      await executor.dispose();
    }
    expect(rows().map((row) => row.reason)).toEqual(["other"]);
  });

  it("deleting an account deletes the reports it made and the reports made of it", async () => {
    await report(BOB, { reportedUserId: DAVE, reason: "spam" });
    await report(DAVE, { reportedUserId: BOB, reason: "other" });
    await report(DAVE, { reportedUserId: ALICE, reason: "other" });
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      await createMessagingAccountRepository(executor).purge(BOB);
    } finally {
      await executor.dispose();
    }
    expect(rows().map((row) => [row.reporter_user_id, row.reported_user_id])).toEqual([[DAVE, ALICE]]);
  });

  it("before the reports table exists (a Worker deployed ahead of its migration), deleting an account and the sweep still work", async () => {
    await report(BOB, { reportedUserId: DAVE, reason: "spam" });
    h.database.db.exec("ALTER TABLE messaging_reports RENAME TO messaging_reports_not_yet");
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      // The member's other rows go; the missing table is skipped, not an error.
      const purged = await createMessagingAccountRepository(executor).purge(BOB);
      expect(purged).toBeDefined();
      const swept = await applyRetention(executor, new Date());
      expect(swept.messaging_reports).toBeUndefined();
      // Any other failure is still a failure: only "no such table" for that table is skipped.
      h.database.db.exec("ALTER TABLE messaging_reports_not_yet RENAME TO messaging_reports");
      h.database.db.exec("ALTER TABLE messaging_reports RENAME COLUMN reporter_user_id TO renamed");
      await expect(createMessagingAccountRepository(executor).purge(DAVE)).rejects.toThrow();
    } finally {
      await executor.dispose();
    }
    // The new routes themselves say they cannot answer; nothing else is touched.
    h.database.db.exec("ALTER TABLE messaging_reports RENAME TO messaging_reports_not_yet");
    expect((await h.call("GET", reportsPath(), ALICE)).status).toBe(500);
    expect((await report(DAVE, { reportedUserId: ALICE, reason: "spam" })).status).toBe(500);
  });

  it("a report is for people: an API key cannot make or read one", async () => {
    const made = await h.call("POST", reportsPath(), BOB, { reportedUserId: DAVE, reason: "spam" }, "service_principal");
    expect(made.status).toBe(403);
    expect((await h.call("GET", reportsPath(), ALICE, undefined, "service_principal")).status).toBe(403);
    expect(rows()).toEqual([]);
  });
});
