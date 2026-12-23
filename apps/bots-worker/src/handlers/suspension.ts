// A workspace's owner suspends a bot, and lifts that suspension (up-safety SF-2).
//
//   POST   /v1/bots/{botId}/suspension   { orgId }
//   DELETE /v1/bots/{botId}/suspension?orgId=org_…
//
// Bots belong to people, not to workspaces, and a suspension is global. So a
// workspace's owner has a say over a bot only through their own members:
// this route suspends a bot only when
//   - the caller may review reports in the workspace (an owner), and
//   - the bot's owner is a current member of that same workspace.
// Anyone else's bot stays with the operators (docs/runbook.md).
//
// A suspension made here is recorded against the workspace
// (bots_workspace_suspensions) and in that workspace's audit trail with who
// did it. An owner of the same workspace can lift it. A suspension with no
// such record is an operator's, and cannot be lifted here.
import type { MembershipFact, PolicyResource, PolicySubject } from "@saas/contracts/policy";
import type { BotsRepository } from "@saas/db/bots";
import type { Actor } from "./registry.js";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { botPublicId, parseBotPublicId } from "../ids.js";

/** The owners' permission, the same one that gates the report queue (packages/policy-engine). */
export const REPORTS_REVIEW_ACTION = "organization.messaging.reports.review";

/** What these routes ask of the workspace: a person's role facts in it, and a policy decision. `null` is "could not ask". */
export interface WorkspaceGate {
  memberships(userId: string, orgId: string): Promise<MembershipFact[] | null>;
  allowed(userId: string, action: string, orgId: string, memberships: MembershipFact[]): Promise<boolean>;
}

/** One line for the workspace's audit trail. Resolves false if it could not be written. */
export type AuditWriter = (entry: {
  type: "bot.suspended" | "bot.suspension_lifted";
  orgId: string;
  actorId: string;
  botId: string;
  botUsername: string;
  requestId: string;
  at: Date;
}) => Promise<boolean>;

export interface SuspensionDeps {
  repo: BotsRepository;
  now: () => Date;
  workspace: WorkspaceGate | null;
  audit: AuditWriter | null;
}

function parseOrgPublicId(publicId: unknown): string | null {
  if (typeof publicId !== "string") return null;
  const m = /^org_([0-9a-f]{32})$/.exec(publicId);
  if (!m) return null;
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const isOrgMember = (facts: MembershipFact[], orgId: string) =>
  facts.some((fact) => fact.kind === "role_assignment" && fact.scope.kind === "organization" && fact.scope.orgId === orgId);

const unavailable = (requestId: string) => errorResponse("internal_error", "Service unavailable", 503, requestId);

/** The caller is a member of the workspace (else 404, as for a workspace that does not exist) who may review reports (else 403). */
async function ownerOnly(actor: Actor, orgId: string, requestId: string, workspace: WorkspaceGate): Promise<Response | null> {
  const mine = await workspace.memberships(actor.subjectId, orgId);
  if (mine === null) return unavailable(requestId);
  if (!isOrgMember(mine, orgId)) return errorResponse("not_found", "Not found", 404, requestId);
  if (!(await workspace.allowed(actor.subjectId, REPORTS_REVIEW_ACTION, orgId, mine))) {
    return errorResponse("forbidden", "Only the workspace's owners can do this", 403, requestId);
  }
  return null;
}

export async function suspendForWorkspace(request: Request, requestId: string, actor: Actor, idParam: string, deps: SuspensionDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return errorResponse("not_found", "Bot not found", 404, requestId);
  const body = await readJsonObject(request);
  const orgId = parseOrgPublicId(body?.orgId);
  if (!orgId) return validationError(requestId, { orgId: ["Must be the workspace's id"] });
  if (!deps.workspace || !deps.audit) return unavailable(requestId);

  const refused = await ownerOnly(actor, orgId, requestId, deps.workspace);
  if (refused) return refused;

  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return errorResponse("not_found", "Bot not found", 404, requestId);

  // The bot's owner must be one of this workspace's members. Not knowing is not "yes".
  const theirs = await deps.workspace.memberships(bot.value.ownerUserId, orgId);
  if (theirs === null) return unavailable(requestId);
  if (!isOrgMember(theirs, orgId)) {
    return errorResponse("forbidden", "This bot belongs to someone outside your workspace. Up's team can suspend it.", 403, requestId, {
      reason: "bot_owner_not_a_member",
    });
  }

  // Already suspended (by this workspace, another, or an operator): nothing changes and nothing new is recorded.
  if (bot.value.status !== "suspended") {
    const now = deps.now();
    const saved = await deps.repo.suspendForWorkspace({ botId: uuid, orgId, by: actor.subjectId, now });
    if (!saved.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    const written = await deps.audit({
      type: "bot.suspended",
      orgId,
      actorId: actor.subjectId,
      botId: botPublicId(uuid),
      botUsername: bot.value.username,
      requestId,
      at: now,
    });
    // An act that is not on the record is undone rather than left unrecorded.
    if (!written) {
      await deps.repo.liftWorkspaceSuspension({ botId: uuid, orgId, now });
      return unavailable(requestId);
    }
  }
  return successResponse({ bot: { id: botPublicId(uuid), status: "suspended" as const } }, requestId);
}

export async function liftForWorkspace(url: URL, requestId: string, actor: Actor, idParam: string, deps: SuspensionDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return errorResponse("not_found", "Bot not found", 404, requestId);
  const orgId = parseOrgPublicId(url.searchParams.get("orgId"));
  if (!orgId) return validationError(requestId, { orgId: ["Must be the workspace's id"] });
  if (!deps.workspace || !deps.audit) return unavailable(requestId);

  const refused = await ownerOnly(actor, orgId, requestId, deps.workspace);
  if (refused) return refused;

  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return errorResponse("not_found", "Bot not found", 404, requestId);
  const record = await deps.repo.workspaceSuspension(uuid);
  if (!record.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  // Only a suspension this workspace made: another workspace's, or an operator's, is not this owner's to lift.
  if (!record.value || record.value.orgId !== orgId) {
    return errorResponse("forbidden", "This bot was not suspended by your workspace.", 403, requestId, { reason: "not_suspended_by_this_workspace" });
  }

  const now = deps.now();
  const lifted = await deps.repo.liftWorkspaceSuspension({ botId: uuid, orgId, now });
  if (!lifted.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  if (lifted.value) {
    const written = await deps.audit({
      type: "bot.suspension_lifted",
      orgId,
      actorId: actor.subjectId,
      botId: botPublicId(uuid),
      botUsername: bot.value.username,
      requestId,
      at: now,
    });
    if (!written) {
      await deps.repo.suspendForWorkspace({ botId: uuid, orgId, by: record.value.suspendedBy, now: new Date(record.value.suspendedAt) });
      return unavailable(requestId);
    }
  }
  return successResponse({ bot: { id: botPublicId(uuid), status: "active" as const } }, requestId);
}

/** The gate over membership-worker and policy-worker's internal routes, as messaging-worker asks them. */
export function workspaceGate(membershipWorker: Fetcher | undefined, policyWorker: Fetcher | undefined, requestId: string): WorkspaceGate | null {
  if (!membershipWorker || !policyWorker) return null;
  const post = async (worker: Fetcher, url: string, body: unknown): Promise<unknown | null> => {
    try {
      const response = await worker.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": requestId },
        body: JSON.stringify(body),
      });
      if (!response.ok) return null;
      const parsed = (await response.json()) as { data?: unknown };
      return parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : null;
    } catch {
      return null;
    }
  };
  return {
    async memberships(userId, orgId) {
      const data = (await post(membershipWorker, "http://membership-worker/v1/internal/membership/authorization-context", {
        subject: { type: "user", id: userId },
        orgId,
      })) as { memberships?: unknown } | null;
      return data && Array.isArray(data.memberships) ? (data.memberships as MembershipFact[]) : null;
    },
    async allowed(userId, action, orgId, memberships) {
      const subject: PolicySubject = { type: "user", id: userId };
      const resource: PolicyResource = { kind: "organization", id: orgId, orgId };
      const data = (await post(policyWorker, "http://policy-worker/v1/internal/policy/authorize", {
        subject,
        action,
        resource,
        context: { memberships },
      })) as { allow?: unknown } | null;
      // Fails closed: no answer is "no".
      return data?.allow === true;
    },
  };
}
