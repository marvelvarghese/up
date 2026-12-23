"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  clearGroupInvite,
  groupInviteFromLocation,
  joinGroupByLink,
  readGroupInvite,
  stashGroupInvite,
  type PendingGroupInvite,
} from "@/lib/up/groups/invite";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { chatPath } from "@/lib/up/routes";
import { useMessenger } from "../messenger-provider";
import { useWorkspace } from "../workspace-context";

const S = GROUP_STRINGS.invite;

/**
 * Put an invite link's fragment aside, in this tab's sessionStorage, so it
 * survives sign-in. Called while the workspace layout first renders, before
 * anything can redirect.
 */
export function captureGroupInvite(): void {
  if (typeof window === "undefined") return;
  const invite = groupInviteFromLocation(window.location);
  if (invite) stashGroupInvite(invite);
}

/** Take the invite's secret off the address bar once it is put aside. */
function dropInviteFragment(): void {
  if (!groupInviteFromLocation(window.location)) return;
  try {
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  } catch {
    /* the fragment stays; nothing depends on it going */
  }
}

/**
 * The question an invite link asks (up-groups GR-3): shown once the member
 * is signed in and in the workspace the link is for. Someone who is not in
 * that workspace never gets here: the shell tells them it is not theirs to
 * open, and the server would refuse them too.
 */
export function GroupJoinGate() {
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const router = useRouter();
  const [invite, setInvite] = React.useState<PendingGroupInvite | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const look = () => {
      captureGroupInvite();
      dropInviteFragment();
      const pending = readGroupInvite();
      if (pending && pending.orgSlug === org.slug) setInvite(pending);
    };
    look();
    // A link opened in a tab that is already on this workspace only changes the fragment.
    window.addEventListener("hashchange", look);
    return () => window.removeEventListener("hashchange", look);
  }, [org.slug]);

  const close = () => {
    clearGroupInvite();
    setInvite(null);
    setError(null);
  };

  const join = async () => {
    if (!messenger || !invite) return;
    setBusy(true);
    setError(null);
    try {
      const conversation = await joinGroupByLink(messenger.groups, invite);
      clearGroupInvite();
      setInvite(null);
      router.push(chatPath(org.slug, conversation.id));
    } catch (cause) {
      const failure = cause as { status?: number; code?: string };
      setError(failure.status === 404 ? S.joinGone : failure.code === "conversation_full" ? S.joinFull : S.joinFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={invite !== null} onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="max-w-sm" data-testid="group-join-dialog">
        <DialogHeader>
          <DialogTitle data-testid="group-join-name">{invite?.name ? S.joinTitle(invite.name) : S.joinTitleUnnamed}</DialogTitle>
          <DialogDescription>{S.joinBody}</DialogDescription>
        </DialogHeader>
        {error && (
          <p className="text-xs text-destructive" role="alert" data-testid="group-join-error">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} data-testid="group-join-cancel" onClick={close}>
            {S.notNow}
          </Button>
          <Button data-testid="group-join-confirm" loading={busy} disabled={!messenger} onClick={() => void join()}>
            {S.join}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
