import type {
  CreateReportRequest,
  CreateReportResponse,
  ListReportsResponse,
  MemberReport,
  ReportReason,
  ReportedMessage,
  ResolveReportRequest,
  ResolveReportResponse,
} from "@saas/contracts/messaging";
import { REPORT_LIMITS, REPORT_REASONS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createReportRepository, type ReportRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember, authorizeReportReviewer } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { isSubjectId } from "../ids.js";
import { openReportText, reportsKeyUsable, sealReportText } from "../report-seal.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

const DAY_MS = 86_400_000;
const HEX32 = /^[0-9a-f]{32}$/;

export function reportPublicId(uuid: string): string {
  return `rpt_${uuid.replace(/-/g, "")}`;
}

export function parseReportPublicId(publicId: string): string | null {
  if (!publicId.startsWith("rpt_")) return null;
  const hex = publicId.slice(4);
  if (!HEX32.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The report as the owners see it: its sealed text opened with the Worker's key. */
async function toPublic(record: ReportRecord, secret: string | undefined): Promise<MemberReport> {
  const note = await openReportText(secret, record.id, "note", record.note);
  const evidence = await openReportText(secret, record.id, "evidence", record.evidence);
  let messages: ReportedMessage[] = [];
  let damaged = false;
  if (evidence) {
    try {
      const parsed = JSON.parse(evidence) as unknown;
      if (Array.isArray(parsed)) messages = parsed as ReportedMessage[];
      else damaged = true;
    } catch {
      damaged = true;
    }
  }
  return {
    id: reportPublicId(record.id),
    reporterUserId: record.reporterUserId,
    reportedUserId: record.reportedUserId,
    reportedBotId: record.reportedBotId,
    reportedBotUsername: record.reportedBotUsername,
    reason: record.reason,
    note: note ?? "",
    messages,
    textUnavailable: note === null || evidence === null || damaged,
    state: record.state,
    resolvedBy: record.resolvedBy,
    resolvedAt: record.resolvedAt,
    createdAt: record.createdAt,
  };
}

type Valid = { reportedUserId: string | null; reportedBotId: string | null; reportedBotUsername: string | null; reason: ReportReason; note: string; messages: ReportedMessage[] };
const BOT_ID_RE = /^bot_[0-9a-f]{32}$/;
const BOT_USERNAME_RE = /^[A-Za-z0-9_]{3,40}$/;

function validate(body: unknown): { ok: true; value: Valid } | { ok: false; fields: Record<string, string[]> } {
  const raw = (body ?? {}) as Partial<CreateReportRequest>;
  const fields: Record<string, string[]> = {};
  const aboutBot = raw.reportedBotId !== undefined;
  if (aboutBot && raw.reportedUserId !== undefined) {
    fields.reportedUserId = ["Report a person or a bot, not both"];
  } else if (aboutBot) {
    if (typeof raw.reportedBotId !== "string" || !BOT_ID_RE.test(raw.reportedBotId)) fields.reportedBotId = ["Must be a bot's id"];
    if (typeof raw.reportedBotUsername !== "string" || !BOT_USERNAME_RE.test(raw.reportedBotUsername)) {
      fields.reportedBotUsername = ["Must be the bot's username"];
    }
  } else if (typeof raw.reportedUserId !== "string" || !isSubjectId(raw.reportedUserId)) {
    fields.reportedUserId = ["Must be a member's id"];
  }
  if (typeof raw.reason !== "string" || !(REPORT_REASONS as readonly string[]).includes(raw.reason)) {
    fields.reason = [`Must be one of: ${REPORT_REASONS.join(", ")}`];
  }
  const note = raw.note === undefined ? "" : raw.note;
  if (typeof note !== "string" || note.length > REPORT_LIMITS.noteMax) fields.note = [`At most ${REPORT_LIMITS.noteMax} characters`];
  const messages: ReportedMessage[] = [];
  const list = raw.messages === undefined ? [] : raw.messages;
  if (!Array.isArray(list) || list.length > REPORT_LIMITS.evidenceMax) {
    fields.messages = [`At most ${REPORT_LIMITS.evidenceMax} messages`];
  } else {
    for (const item of list as unknown[]) {
      const m = (item ?? {}) as Partial<ReportedMessage>;
      if (
        typeof m.senderUserId !== "string" ||
        !isSubjectId(m.senderUserId) ||
        typeof m.sentAt !== "string" ||
        Number.isNaN(Date.parse(m.sentAt)) ||
        typeof m.text !== "string" ||
        m.text.length === 0 ||
        m.text.length > REPORT_LIMITS.evidenceTextMax
      ) {
        fields.messages = [`Each message needs a sender, a time and 1 to ${REPORT_LIMITS.evidenceTextMax} characters of text`];
        break;
      }
      // Only these three fields are kept, whatever else was sent.
      messages.push({ senderUserId: m.senderUserId, sentAt: new Date(Date.parse(m.sentAt)).toISOString(), text: m.text });
    }
  }
  // A bot's chat is not end-to-end encrypted and is not this context's to quote: a bot report is a reason and a note.
  if (aboutBot && messages.length > 0) fields.messages = ["A report of a bot carries no messages"];
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    value: {
      reportedUserId: aboutBot ? null : (raw.reportedUserId as string),
      reportedBotId: aboutBot ? (raw.reportedBotId as string) : null,
      reportedBotUsername: aboutBot ? (raw.reportedBotUsername as string) : null,
      reason: raw.reason as ReportReason,
      note: (note as string).trim(),
      messages,
    },
  };
}

/**
 * POST /v1/organizations/{org}/reports (up-safety SF-2)
 *
 * A member reports another member of the workspace, or a bot, to the
 * workspace's owners: a reason, a note if they wish, and (for a person) the
 * messages they chose to attach from their own device. Those messages left end-to-end encryption on that device, by the
 * reporter's choice; the server keeps them and the note sealed under a key it
 * holds only for reports, for the owners, until the report is dismissed or
 * 90 days have passed. The reported person is not told. Nothing here is logged.
 */
export async function handleCreateReport(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  now: Date = new Date(),
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validate(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const input = valid.value;
  if (input.reportedUserId === actor.subjectId) return validationError(requestId, { reportedUserId: ["You can't report yourself"] });

  if (bindingsMissing(env)) return unavailable(requestId);
  // Without the key nothing a reporter writes is stored: a report is refused rather than kept readable.
  if (!(await reportsKeyUsable(env.REPORTS_KEY))) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  // Only a current member of this workspace can be reported to its owners. Not knowing is not "no".
  // A bot belongs to no workspace: its id is kept as given, and the owners' screen looks it up.
  if (input.reportedUserId !== null) {
    const members = await activeMembersAmong(env, [input.reportedUserId], orgId, requestId);
    if (!members) return unavailable(requestId);
    if (!members.has(input.reportedUserId)) return errorResponse("not_found", "Not found", 404, requestId);
  }

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const reports = createReportRepository(executor);
    const open = await reports.countOpenForReporter(orgId, actor.subjectId);
    if (!open.ok) return errorResponse("internal_error", "Could not send the report", 500, requestId);
    if (open.value >= REPORT_LIMITS.openPerReporter) {
      return validationError(requestId, {
        reportedUserId: [`You have ${REPORT_LIMITS.openPerReporter} reports the owners have not looked at yet. Try again once they have`],
      });
    }
    const id = crypto.randomUUID();
    const saved = await reports.create({
      id,
      orgId,
      reporterUserId: actor.subjectId,
      reportedUserId: input.reportedUserId,
      reportedBotId: input.reportedBotId,
      reportedBotUsername: input.reportedBotUsername,
      reason: input.reason,
      note: await sealReportText(env.REPORTS_KEY!, id, "note", input.note),
      evidence: input.messages.length > 0 ? await sealReportText(env.REPORTS_KEY!, id, "evidence", JSON.stringify(input.messages)) : "",
      now,
    });
    if (!saved.ok) return errorResponse("internal_error", "Could not send the report", 500, requestId);
    const body: CreateReportResponse = { report: { id: reportPublicId(saved.value.id), createdAt: saved.value.createdAt } };
    return successResponse(body, requestId, 201);
  } finally {
    await executor.dispose();
  }
}

/**
 * GET /v1/organizations/{org}/reports (up-safety SF-2)
 *
 * The owners' queue: the workspace's reports of the last 90 days, open ones
 * first. Owners only; another member gets 403.
 */
export async function handleListReports(env: Env, requestId: string, actor: ActorContext, orgId: string, now: Date = new Date()): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeReportReviewer(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    // The sweep runs on a timer; a report past its 90 days is not shown even if it has not been swept yet.
    const since = new Date(now.getTime() - REPORT_LIMITS.retentionDays * DAY_MS);
    const listed = await createReportRepository(executor).listForOrg(orgId, since, REPORT_LIMITS.listMax);
    if (!listed.ok) return errorResponse("internal_error", "Could not read reports", 500, requestId);
    const body: ListReportsResponse = { reports: await Promise.all(listed.value.map((record) => toPublic(record, env.REPORTS_KEY))) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * PATCH /v1/organizations/{org}/reports/{id} (up-safety SF-2)
 *
 * An owner dismisses an open report (which deletes its note and attached
 * messages), or marks it acted on (after removing
 * the member, which is membership's own route). Owners only. A report that
 * is not open, or not this workspace's, is 404.
 */
export async function handleResolveReport(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  reportId: string,
  now: Date = new Date(),
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<ResolveReportRequest>;
  if (raw.state !== "dismissed" && raw.state !== "acted") return validationError(requestId, { state: ['Must be "dismissed" or "acted"'] });

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeReportReviewer(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const resolved = await createReportRepository(executor).resolve({ orgId, id: reportId, state: raw.state, by: actor.subjectId, now });
    if (!resolved.ok) {
      return resolved.error.code === "not_found"
        ? errorResponse("not_found", "Not found", 404, requestId)
        : errorResponse("internal_error", "Could not update the report", 500, requestId);
    }
    const body: ResolveReportResponse = { report: await toPublic(resolved.value, env.REPORTS_KEY) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
