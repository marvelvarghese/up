// Reports of a person or a message (up-safety SF-2): what a member chose to
// tell their workspace's owners about another member. The one messaging table
// that holds readable text: the reporter's note, and the messages the
// reporter attached from their own device. Rows are swept 90 days after they
// were made (../retention).

import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export type ReportReason = "spam" | "harassment" | "illegal" | "other";
export type ReportState = "open" | "dismissed" | "acted";

export interface ReportRecord {
  id: string;
  orgId: string;
  reporterUserId: string;
  /** The member reported; null when a bot is. */
  reportedUserId: string | null;
  /** The bot reported (`bot_<32 hex>`); null when a person is. */
  reportedBotId: string | null;
  /** The bot's @username as the reporter's device had it; not verified by this context. */
  reportedBotUsername: string | null;
  reason: ReportReason;
  /** Sealed by the handler (or empty): this layer never sees it readable. */
  note: string;
  /** Sealed by the handler (or empty). */
  evidence: string;
  state: ReportState;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export type ReportResult<T> = { ok: true; value: T } | { ok: false; error: { code: "database_error" | "not_found"; message: string } };

export interface ReportRepository {
  create(input: {
    id: string;
    orgId: string;
    reporterUserId: string;
    reportedUserId: string | null;
    reportedBotId: string | null;
    reportedBotUsername: string | null;
    reason: ReportReason;
    note: string;
    evidence: string;
    now: Date;
  }): Promise<ReportResult<ReportRecord>>;
  /** A workspace's reports made since `since`, open ones first, then newest first. */
  listForOrg(orgId: string, since: Date, limit: number): Promise<ReportResult<ReportRecord[]>>;
  countOpenForReporter(orgId: string, reporterUserId: string): Promise<ReportResult<number>>;
  /** Dismiss or act on an open report; dismissing deletes its note and attached messages. `not_found` if there is none open by that id in the workspace. */
  resolve(input: { orgId: string; id: string; state: "dismissed" | "acted"; by: string; now: Date }): Promise<ReportResult<ReportRecord>>;
}

const fail = (message: string) => ({ ok: false as const, error: { code: "database_error" as const, message } });
const COLUMNS = "id, org_id, reporter_user_id, reported_user_id, reported_bot_id, reported_bot_username, reason, note, evidence, state, resolved_by, resolved_at, created_at";

function map(row: SqlRow): ReportRecord {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    reporterUserId: String(row.reporter_user_id),
    reportedUserId: row.reported_user_id == null ? null : String(row.reported_user_id),
    reportedBotId: row.reported_bot_id == null ? null : String(row.reported_bot_id),
    reportedBotUsername: row.reported_bot_username == null ? null : String(row.reported_bot_username),
    reason: String(row.reason) as ReportReason,
    note: String(row.note ?? ""),
    evidence: String(row.evidence ?? ""),
    state: String(row.state) as ReportState,
    resolvedBy: row.resolved_by == null ? null : String(row.resolved_by),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
    createdAt: String(row.created_at),
  };
}

export function createReportRepository(executor: SqlExecutor): ReportRepository {
  return {
    async create(input) {
      try {
        const result = await executor.execute(
          `INSERT INTO messaging_reports (id, org_id, reporter_user_id, reported_user_id, reported_bot_id, reported_bot_username, reason, note, evidence, state, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', $10)
           RETURNING ${COLUMNS}`,
          [
            input.id,
            input.orgId,
            input.reporterUserId,
            input.reportedUserId,
            input.reportedBotId,
            input.reportedBotUsername,
            input.reason,
            input.note,
            input.evidence,
            input.now.toISOString(),
          ],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: map(row) } : fail("Report was not stored");
      } catch {
        return fail("Could not store the report");
      }
    },

    async listForOrg(orgId, since, limit) {
      try {
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_reports
           WHERE org_id = $1 AND created_at >= $2
           ORDER BY CASE state WHEN 'open' THEN 0 ELSE 1 END, created_at DESC, id
           LIMIT $3`,
          [orgId, since.toISOString(), limit],
        );
        return { ok: true, value: result.rows.map(map) };
      } catch {
        return fail("Could not list the reports");
      }
    },

    async countOpenForReporter(orgId, reporterUserId) {
      try {
        const result = await executor.execute(
          `SELECT COUNT(*) AS n FROM messaging_reports WHERE reporter_user_id = $1 AND org_id = $2 AND state = 'open'`,
          [reporterUserId, orgId],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return fail("Could not count the reports");
      }
    },

    async resolve(input) {
      try {
        const result = await executor.execute(
          // A dismissed report keeps who, whom, why and when; what the reporter wrote and attached is deleted.
          `UPDATE messaging_reports SET state = $1, resolved_by = $2, resolved_at = $3,
             note = CASE WHEN $1 = 'dismissed' THEN '' ELSE note END,
             evidence = CASE WHEN $1 = 'dismissed' THEN '' ELSE evidence END
           WHERE id = $4 AND org_id = $5 AND state = 'open'
           RETURNING ${COLUMNS}`,
          [input.state, input.by, input.now.toISOString(), input.id, input.orgId],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: map(row) } : { ok: false, error: { code: "not_found", message: "No open report by that id" } };
      } catch {
        return fail("Could not update the report");
      }
    },
  };
}
