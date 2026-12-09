"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { UpMark } from "@/components/up/up-mark";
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

  return (
    <div className="grid min-h-dvh place-items-center bg-up-thread px-4" data-testid="join-page" data-stage={stage}>
      <div className="w-full max-w-md rounded-2xl border bg-card p-6 text-center shadow-sm">
        <UpMark className="mx-auto mb-4 h-11 w-11" />
        {stage === "invalid" ? (
          <>
            <h1 className="text-lg font-semibold tracking-tight">This invitation link is not complete</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Open the link from your invitation again, or ask the person who invited you for a new one.
            </p>
            <Button className="mt-5" variant="outline" onClick={() => router.replace("/")}>
              Go to Up
            </Button>
          </>
        ) : stage === "failed" ? (
          <>
            <h1 className="text-lg font-semibold tracking-tight">Couldn&apos;t join</h1>
            <p className="mt-2 text-sm text-muted-foreground" data-testid="join-error">
              {message}
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  clearPendingJoin();
                  router.replace("/");
                }}
              >
                Go to Up
              </Button>
              <Button onClick={() => void join()}>Try again</Button>
            </div>
          </>
        ) : stage === "reading" ? (
          <p className="text-sm text-muted-foreground">Opening your invitation…</p>
        ) : (
          <>
            <h1 className="text-lg font-semibold tracking-tight">You&apos;re invited to a workspace on Up</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Joining lets you message the people in it. Messages are end-to-end encrypted: this browser will make
              your keys when you join.
            </p>
            <Button className="mt-5" loading={stage === "joining"} data-testid="join-accept" onClick={() => void join()}>
              Join workspace
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
