// Data retention (up-launch LN-4): how long each table keeps a row once it is
// no longer needed, and the sweep that enforces it.
//
// Tables whose rows live as long as the account (devices, memberships, the
// account itself) are not swept: they go when the person deletes their
// account (../messaging/account.ts, ../membership/account.ts,
// ../identity/account.ts). specs/epics/up-launch/retention.md is the policy
// in words, table by table; tests check the two agree.
//
// Each rule is one bounded DELETE: at most `batchSize` rows a statement and
// `maxBatches` statements a rule a run, so one sweep never holds the database
// for long; whatever is left goes at the next run. Times are ISO-8601 text,
// compared as text, which orders correctly for the format every table uses.

import { isMissingTable } from "../d1/errors.js";
import type { SqlExecutor } from "../d1/executor.js";

export interface RetentionRule {
  table: string;
  /** What is removed and when, in words (the retention document quotes it). */
  rule: string;
  /** Rows matching this, with `$1` = the cutoff (now − `days`), are deleted. */
  where: string;
  days: number;
}

const DAY_MS = 86_400_000;

export const RETENTION_RULES: readonly RetentionRule[] = [
  {
    table: "identity_login_challenges",
    rule: "sign-in codes, 1 day after they expire",
    where: "expires_at < $1",
    days: 1,
  },
  {
    table: "identity_phone_challenges",
    rule: "text-message sign-in codes, 1 day after they expire",
    where: "expires_at < $1",
    days: 1,
  },
  {
    table: "identity_sessions",
    rule: "sessions, 30 days after they expire or are signed out",
    where: "(expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $1))",
    days: 30,
  },
  {
    table: "identity_security_events",
    rule: "sign-in history, after 90 days",
    where: "occurred_at < $1",
    days: 90,
  },
  {
    table: "notifications_notification_attempts",
    rule: "mail delivery attempts, after 30 days",
    where: "attempted_at < $1",
    days: 30,
  },
  {
    table: "notifications_notifications",
    rule: "mail sent (sign-in codes, invitations), 30 days after it was queued, once no attempt refers to it",
    where:
      "queued_at < $1 AND NOT EXISTS (SELECT 1 FROM notifications_notification_attempts a WHERE a.notification_id = notifications_notifications.id)",
    days: 30,
  },
  {
    table: "membership_organization_invitations",
    rule: "invitations, 90 days after they were sent, once accepted, revoked or expired",
    where: "created_at < $1 AND (status <> 'pending' OR expires_at < $1)",
    days: 90,
  },
  {
    table: "messaging_device_links",
    rule: "device-link requests, as soon as they expire",
    where: "expires_at < $1",
    days: 0,
  },
  {
    table: "messaging_mesh_credentials",
    rule: "mesh credentials, 1 day after they expire",
    where: "expires_at < $1",
    days: 1,
  },
  {
    table: "messaging_prekeys",
    rule: "one-time prekeys, 7 days after they were handed out",
    where: "consumed_at IS NOT NULL AND consumed_at < $1",
    days: 7,
  },
  {
    table: "messaging_status_items",
    rule: "Status items, as soon as their 24 hours are up",
    where: "expires_at < $1",
    days: 0,
  },
  {
    table: "messaging_conversation_mutes",
    rule: "mutes, as soon as their time has passed",
    where: "muted_until IS NOT NULL AND muted_until < $1",
    days: 0,
  },
  {
    table: "messaging_reports",
    rule: "reports of a person or a message, 90 days after they were made",
    where: "created_at < $1",
    days: 90,
  },
  {
    table: "events_audit_entries",
    rule: "workspace audit entries, after 365 days",
    where: "created_at < $1",
    days: 365,
  },
  {
    table: "events_event_log",
    rule: "the event log behind audit entries, after 365 days, once no audit entry refers to it",
    where: "created_at < $1 AND NOT EXISTS (SELECT 1 FROM events_audit_entries a WHERE a.event_id = events_event_log.id)",
    days: 365,
  },
];

export interface RetentionOptions {
  batchSize?: number;
  maxBatches?: number;
}

/** Apply every rule once. Returns rows deleted per table (tables with none are omitted). */
export async function applyRetention(
  executor: SqlExecutor,
  now: Date,
  options: RetentionOptions = {},
): Promise<Record<string, number>> {
  const batchSize = options.batchSize ?? 500;
  const maxBatches = options.maxBatches ?? 10;
  const deleted: Record<string, number> = {};
  for (const rule of RETENTION_RULES) {
    const cutoff = new Date(now.getTime() - rule.days * DAY_MS).toISOString();
    let total = 0;
    try {
      for (let i = 0; i < maxBatches; i++) {
        const result = await executor.execute(
          `DELETE FROM ${rule.table} WHERE rowid IN (SELECT rowid FROM ${rule.table} WHERE ${rule.where} LIMIT $2) RETURNING 1`,
          [cutoff, batchSize],
        );
        total += result.rowCount;
        if (result.rowCount < batchSize) break;
      }
    } catch (error) {
      // A rule can deploy minutes before its table's migration is applied: there is nothing to sweep yet, and
      // the other rules must still run. Any other failure stops the sweep, as before.
      if (!isMissingTable(error, rule.table)) throw error;
    }
    if (total > 0) deleted[rule.table] = total;
  }
  return deleted;
}
