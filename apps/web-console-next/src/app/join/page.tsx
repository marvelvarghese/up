"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AuthFrame } from "@/components/auth/auth-frame";
import { WorkspaceAvatar, invitationLine } from "@/components/auth/invitation-card";
import { PillButton } from "@/components/auth/steps";
import { useMyInvitations } from "@/components/up/invitations";
import { brandName } from "@/lib/app-config";
import { wrap } from "@/lib/api";
import { writeLastOrgSlug } from "@/lib/last-org";
import { qk } from "@/lib/query";
import { readStoredToken, useSession } from "@/lib/session";
import { clearPendingJoin, readPendingJoin, stashPendingJoin } from "@/lib/up/pending-join";
import { parseJoinFragment, workspacePath, type JoinTarget } from "@/lib/up/routes";

type Stage = "reading" | "confirm" | "joining" | "invalid" | "failed";

/**
 * /join#org=…&token=… — the link an invitation carries.
 *
 * The workspace and the one-time token are in the fragment, so no server
 * sees them in a URL. Signed out, the person is sent to sign in first and
 * comes back; signed in, they confirm and join, and land in the messenger,
 * where this browser registers as their device.
 */
export default function JoinPage() {
  const router = useRouter();
  const { client } = useSession();
  const qc = useQueryClient();
  const [stage, setStage] = React.useState<Stage>("reading");
  const [target, setTarget] = React.useState<JoinTarget | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  // The link carries only the workspace's id: its name and the inviter come
  // from the account's own invitations, when the server has the route.
  const invitations = useMyInvitations(target !== null && stage !== "reading");

  React.useEffect(() => {
    const fromLink = parseJoinFragment(window.location.hash);
    // Take the token out of the address bar and the history entry.
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    const found = fromLink ?? readPendingJoin();
    if (!found) {
      setStage("invalid");
      return;
    }
    if (!readStoredToken()) {
      stashPendingJoin(found);
      router.replace("/login");
      return;
    }
    setTarget(found);
    setStage("confirm");
  }, [router]);

  const join = async () => {
    if (!target) return;
    setStage("joining");
    const accepted = await wrap(() => client.memberships.acceptInvitation(target.orgId, { token: target.token }));
    if (!accepted.ok) {
      setMessage(
        accepted.error.code === "not_found"
          ? "This invitation is not for the account you are signed in with, or it was cancelled."
          : accepted.error.message,
      );
      setStage("failed");
      return;
    }
    clearPendingJoin();
    const orgs = await wrap(async () => (await client.organizations.list()).organizations);
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    const joined = orgs.ok ? orgs.data.find((org) => org.id === target.orgId) : undefined;
    if (joined) {
      writeLastOrgSlug(joined.slug);
      router.replace(workspacePath(joined.slug));
    } else {
      router.replace("/");
    }
  };

  const known = invitations.data?.find((invitation) => invitation.organization.id === target?.orgId);
  const workspaceName = known?.organization.name ?? null;

  return (
    <AuthFrame brand={brandName()}>
      <div
        className="flex flex-1 flex-col items-center px-8 pb-[max(env(safe-area-inset-bottom),1.75rem)] pt-[max(env(safe-area-inset-top),1rem)] text-center wide:p-0"
        data-testid="join-page"
        data-stage={stage}
      >
        <div className="flex w-full max-w-sm flex-1 flex-col items-center justify-center" aria-live="polite">
          {stage === "invalid" ? (
            <>
              <WorkspaceAvatar name={null} />
              <h1 className="mt-6 text-xl font-semibold tracking-tight">This invitation link is not complete</h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Open the link from your invitation again, or ask the person who invited you for a new one.
              </p>
            </>
          ) : stage === "failed" ? (
            <>
              <WorkspaceAvatar name={workspaceName} />
              <h1 className="mt-6 text-xl font-semibold tracking-tight">Couldn&apos;t join</h1>
              <p role="alert" className="mt-2 text-sm leading-relaxed text-muted-foreground" data-testid="join-error">
                {message}
              </p>
            </>
          ) : stage === "reading" ? (
            <p className="text-sm text-muted-foreground" role="status">
              Opening your invitation…
            </p>
          ) : (
            <>
              <WorkspaceAvatar name={workspaceName} />
              <h1 className="mt-6 text-balance text-[22px] font-semibold leading-snug tracking-tight" data-testid="join-title">
                {invitationLine(known?.invitedBy.displayName, workspaceName)}
              </h1>
              <p className="mt-3 text-balance text-sm leading-relaxed text-muted-foreground">
                Join to message the people in it. Messages are end-to-end encrypted: this browser makes your keys when
                you join.
              </p>
            </>
          )}
        </div>
        <div className="flex w-full flex-col items-center gap-2 pt-10">
          {stage === "invalid" ? (
            <PillButton type="button" onClick={() => router.replace("/")}>
              Go to Up
            </PillButton>
          ) : stage === "failed" ? (
            <>
              <PillButton type="button" onClick={() => void join()}>
                Try again
              </PillButton>
              <button
                type="button"
                className="h-9 rounded-full px-4 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
                onClick={() => {
                  clearPendingJoin();
                  router.replace("/");
                }}
              >
                Go to Up
              </button>
            </>
          ) : stage === "reading" ? null : (
            <>
              <PillButton type="button" className="wide:min-w-[260px]" loading={stage === "joining"} data-testid="join-accept" onClick={() => void join()}>
                Join
              </PillButton>
              <button
                type="button"
                disabled={stage === "joining"}
                className="h-9 rounded-full px-4 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent disabled:opacity-50"
                onClick={() => {
                  clearPendingJoin();
                  router.replace("/");
                }}
              >
                Not now
              </button>
            </>
          )}
        </div>
      </div>
    </AuthFrame>
  );
}
