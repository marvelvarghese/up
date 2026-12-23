"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { wrap, type ApiResult } from "@/lib/api";
import { writeLastOrgSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import {
  acceptMyInvitation,
  declineMyInvitation,
  fetchMyInvitations,
  isNotFound,
  type PendingInvitation,
} from "@/lib/up/api";
import { roleLabel } from "@/lib/up/people";
import { workspacePath } from "@/lib/up/routes";
import { myInvitationsKey } from "./workspace-context";

/**
 * Invitations waiting for the signed-in account. A server without the route
 * yet answers 404, which reads as "none".
 */
export function useMyInvitations(enabled = true) {
  const { client } = useSession();
  return useApiQuery(
    myInvitationsKey(),
    async (): Promise<ApiResult<PendingInvitation[]>> => {
      const result = await wrap(() => fetchMyInvitations(client.transport));
      if (!result.ok && isNotFound({ status: result.status, code: result.error.code })) {
        return { ok: true, data: [], meta: { requestId: "", cursor: null } };
      }
      return result;
    },
    { enabled },
  );
}

/** The pending invitations, each with Accept and Decline. Renders nothing when there are none. */
export function PendingInvitations({ heading, onJoined }: { heading?: string; onJoined?: () => void }) {
  const { client } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const invitations = useMyInvitations();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const rows = invitations.data ?? [];
  if (rows.length === 0) return null;

  const accept = async (invitation: PendingInvitation) => {
    setBusy(invitation.id);
    setError(null);
    const result = await wrap(() => acceptMyInvitation(client.transport, invitation.id));
    if (!result.ok) {
      setBusy(null);
      setError(result.error.message);
      return;
    }
    // The workspace is in the account's list now: find its address and go.
    const orgs = await wrap(async () => (await client.organizations.list()).organizations);
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    void qc.invalidateQueries({ queryKey: myInvitationsKey() });
    setBusy(null);
    const joined = orgs.ok ? orgs.data.find((org) => org.id === invitation.organization.id) : undefined;
    onJoined?.();
    if (joined) {
      writeLastOrgSlug(joined.slug);
      router.push(workspacePath(joined.slug));
    }
  };

  const decline = async (invitation: PendingInvitation) => {
    setBusy(invitation.id);
    setError(null);
    const result = await wrap(() => declineMyInvitation(client.transport, invitation.id));
    setBusy(null);
    if (!result.ok) setError(result.error.message);
    void qc.invalidateQueries({ queryKey: myInvitationsKey() });
  };

  return (
    <section data-testid="pending-invitations" className="space-y-2">
      {heading && <h2 className="text-sm font-semibold">{heading}</h2>}
      <ul className="space-y-2">
        {rows.map((invitation) => (
          <li key={invitation.id} className="flex items-center gap-3 rounded-xl border bg-card p-3" data-testid="pending-invitation">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-up-accent-soft text-sm font-semibold text-up-accent">
              {invitation.organization.name.charAt(0).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span dir="auto" className="up-line block truncate text-sm font-medium">{invitation.organization.name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {invitation.invitedBy.displayName
                  ? t("invitations.invitedYouAs", { name: invitation.invitedBy.displayName, role: roleLabel(invitation.role).toLowerCase() })
                  : t("invitations.youWereInvitedAs", { role: roleLabel(invitation.role).toLowerCase() })}
              </span>
            </span>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void decline(invitation)}>
              {t("invitations.decline")}
            </Button>
            <Button size="sm" loading={busy === invitation.id} disabled={busy !== null} onClick={() => void accept(invitation)}>
              {t("invitations.join")}
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
