"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useMyInvitations } from "@/components/up/invitations";
import { myInvitationsKey } from "@/components/up/workspace-context";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { writeLastOrgSlug } from "@/lib/last-org";
import { qk } from "@/lib/query";
import { useSession } from "@/lib/session";
import { acceptMyInvitation, declineMyInvitation, type PendingInvitation } from "@/lib/up/api";
import { roleLabel } from "@/lib/up/people";
import { workspacePath } from "@/lib/up/routes";
import { PillButton } from "./steps";

/** A workspace's picture until workspaces have one: its initial in a circle. */
export function WorkspaceAvatar({ name, size = "lg" }: { name: string | null; size?: "md" | "lg" }) {
  const initial = name?.trim().charAt(0).toUpperCase() || "";
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full bg-up-accent-soft font-semibold text-up-accent",
        size === "lg" ? "h-20 w-20 text-3xl" : "h-12 w-12 text-lg",
      )}
    >
      {initial || (
        <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      )}
    </span>
  );
}

/** "Asha invited you to Harbour Street", or the plainest true sentence when a name is missing. */
export function invitationLine(inviter: string | null | undefined, workspace: string | null | undefined): string {
  const who = inviter?.trim();
  const where = workspace?.trim();
  if (who && where) return t("invitationCard.invitedYouTo", { who, where });
  if (where) return t("invitationCard.youreInvitedTo", { where });
  if (who) return t("invitationCard.invitedYouToAWorkspaceOn", { who });
  return t("invitationCard.youreInvitedToAWorkspaceOn");
}

/**
 * The invitations waiting for this account, one card each: the workspace's
 * circle, who invited you, a large Join and a quiet Decline.
 */
export function InvitationCards() {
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
    const orgs = await wrap(async () => (await client.organizations.list()).organizations);
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    void qc.invalidateQueries({ queryKey: myInvitationsKey() });
    const joined = orgs.ok ? orgs.data.find((org) => org.id === invitation.organization.id) : undefined;
    if (joined) {
      writeLastOrgSlug(joined.slug);
      router.push(workspacePath(joined.slug));
    } else {
      setBusy(null);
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
    <section data-testid="pending-invitations" aria-labelledby="invitations-title" className="space-y-3">
      <h2 id="invitations-title" className="sr-only">
        {t("invitationCard.invitations")}
      </h2>
      <ul className="space-y-3">
        {rows.map((invitation) => (
          <li
            key={invitation.id}
            data-testid="pending-invitation"
            className="flex flex-col items-center rounded-2xl border bg-card px-6 pb-5 pt-6 text-center"
          >
            <WorkspaceAvatar name={invitation.organization.name} />
            <p className="mt-4 text-balance text-[17px] font-semibold leading-snug tracking-tight">
              {invitationLine(invitation.invitedBy.displayName, invitation.organization.name)}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">{t("invitationCard.youllJoinAs", { role: roleLabel(invitation.role).toLowerCase() })}</p>
            <PillButton
              type="button"
              className="mt-5 wide:w-full wide:max-w-xs"
              loading={busy === invitation.id}
              disabled={busy !== null}
              onClick={() => void accept(invitation)}
              data-testid="invitation-join"
            >
              {t("invitationCard.join")}
            </PillButton>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decline(invitation)}
              className="mt-2 h-9 rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent disabled:opacity-50"
              data-testid="invitation-decline"
            >
              {t("invitationCard.decline")}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-center text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
