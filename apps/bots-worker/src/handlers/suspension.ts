// A workspace's owner suspends a bot (up-safety SF-2).
//
//   POST /v1/bots/{botId}/suspension   { orgId }
//
// Bots belong to people, not to workspaces, so a workspace's owner has no say
// over a bot in general. They do have a say over their own members: this
// route suspends a bot only when
//   - the caller may review reports in the workspace (an owner), and
//   - the bot's owner is a member of that same workspace.
// Anyone else's bot stays with the operators (docs/runbook.md). The route
// only suspends: lifting a suspension is the operators' too, so an owner
// cannot undo one an operator made.
import type { MembershipFact, PolicyResource, PolicySubject } from "@saas/contracts/policy";
import type { BotsRepository } from "@saas/db/bots";
import type { Actor } from "./registry.js";
import { errorResponse, readJsonObject, successResponse, validationError } from "../http.js";
import { botPublicId, parseBotPublicId } from "../ids.js";

/** The owners' permission, the same one that gates the report queue (packages/policy-engine). */
export const REPORTS_REVIEW_ACTION = "organization.messaging.reports.review";

/** What this route asks of the workspace: a person's role facts in it, and a policy decision. `null` is "could not ask". */
export interface WorkspaceGate {
  memberships(userId: string, orgId: string): Promise<MembershipFact[] | null>;
  allowed(userId: string, action: string, orgId: string, memberships: MembershipFact[]): Promise<boolean>;
}

export interface SuspensionDeps {
  repo: BotsRepository;
  now: () => Date;
  workspace: WorkspaceGate | null;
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

export async function suspendForWorkspace(request: Request, requestId: string, actor: Actor, idParam: string, deps: SuspensionDeps): Promise<Response> {
  const uuid = parseBotPublicId(idParam);
  if (!uuid) return errorResponse("not_found", "Bot not found", 404, requestId);
  const body = await readJsonObject(request);
  const orgId = parseOrgPublicId(body?.orgId);
  if (!orgId) return validationError(requestId, { orgId: ["Must be the workspace's id"] });
  if (!deps.workspace) return errorResponse("internal_error", "Service unavailable", 503, requestId);

  // The caller: a member of the workspace (else 404, as for a workspace that does not exist) who may review reports (else 403).
  const mine = await deps.workspace.memberships(actor.subjectId, orgId);
  if (mine === null) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!isOrgMember(mine, orgId)) return errorResponse("not_found", "Not found", 404, requestId);
  if (!(await deps.workspace.allowed(actor.subjectId, REPORTS_REVIEW_ACTION, orgId, mine))) {
    return errorResponse("forbidden", "Only the workspace's owners can suspend a bot", 403, requestId);
  }

  const bot = await deps.repo.getBot(uuid);
  if (!bot.ok) return errorResponse("not_found", "Bot not found", 404, requestId);

  // The bot's owner must be one of this workspace's members. Not knowing is not "yes".
  const theirs = await deps.workspace.memberships(bot.value.ownerUserId, orgId);
  if (theirs === null) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!isOrgMember(theirs, orgId)) {
    return errorResponse("forbidden", "This bot belongs to someone outside your workspace. Up's team can suspend it.", 403, requestId, {
      reason: "bot_owner_not_a_member",
    });
  }

  if (bot.value.status !== "suspended") {
    const saved = await deps.repo.setStatus(uuid, "suspended", deps.now());
    if (!saved.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
  return successResponse({ bot: { id: botPublicId(uuid), status: "suspended" as const } }, requestId);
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
