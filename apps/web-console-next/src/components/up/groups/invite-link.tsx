"use client";

import * as React from "react";
import { Link2, QrCode, RefreshCw } from "lucide-react";
import type { ConversationInvite } from "@saas/contracts/messaging";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { QR_MAX_BYTES, groupInviteLink } from "@/lib/up/groups/invite";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import type { ConversationRecord } from "@/lib/up/message-store";
import { encodeQr, qrPath } from "@/lib/up/qr";
import { useMessenger } from "../messenger-provider";
import { useWorkspace } from "../workspace-context";

const S = GROUP_STRINGS.invite;

/**
 * Group info, for admins: the group's invite link and its QR code (up-groups
 * GR-3). The token is the server's; the group's name is added here, in the
 * link's fragment, and never sent anywhere.
 */
export function GroupInviteSection({ conversation }: { conversation: ConversationRecord }) {
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const [invite, setInvite] = React.useState<ConversationInvite | null | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [showQr, setShowQr] = React.useState(false);
  const [asking, setAsking] = React.useState<"reset" | "off" | null>(null);
  const api = messenger?.groups.invites;

  React.useEffect(() => {
    if (!api) return;
    let live = true;
    setInvite(undefined);
    api.get(conversation.id).then(
      (found) => live && setInvite(found),
      () => live && setError(S.failed),
    );
    return () => {
      live = false;
    };
    // The messenger's host object is made afresh on every read; the messenger is what can change.
  }, [messenger, conversation.id]);

  const name = conversation.groupName || "";
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const target = invite ? { conversationId: conversation.id, token: invite.token, name } : null;
  const link = target ? groupInviteLink(origin, org.slug, target) : null;
  const qr = React.useMemo(() => {
    if (!target || !showQr) return null;
    try {
      return encodeQr(new TextEncoder().encode(groupInviteLink(origin, org.slug, target, QR_MAX_BYTES)));
    } catch {
      return null;
    }
    // `target` is rebuilt on every render from these.
  }, [showQr, origin, org.slug, conversation.id, invite?.token, name]);

  if (!api) return null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : S.failed);
    } finally {
      setBusy(false);
    }
  };
  const reset = () => run(async () => setInvite(await api.reset(conversation.id)));
  const turnOff = () =>
    run(async () => {
      await api.remove(conversation.id);
      setInvite(null);
      setShowQr(false);
    });

  return (
    <div className="mb-4 border-y bg-up-pane px-5 py-3.5" data-testid="group-invite">
      <h4 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Link2 className="h-3.5 w-3.5" aria-hidden /> {S.heading}
      </h4>
      <p className="mt-1 text-xs text-muted-foreground">{S.help}</p>
      {invite === null && (
        <Button size="sm" className="mt-3" data-testid="group-invite-create" loading={busy} onClick={() => void reset()}>
          {S.create}
        </Button>
      )}
      {link && (
        <>
          <label className="mt-3 block">
            <span className="sr-only">{S.linkLabel}</span>
            <input
              readOnly
              value={link}
              data-testid="group-invite-link"
              onFocus={(event) => event.currentTarget.select()}
              className="h-9 w-full rounded-lg border bg-up-row px-3 font-mono text-xs outline-none focus-visible:border-up-accent"
            />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <CopyButton value={link} label={S.copy} copiedLabel={S.copied} data-testid="group-invite-copy" />
            <Button size="sm" variant="outline" data-testid="group-invite-qr-toggle" aria-expanded={showQr} onClick={() => setShowQr((shown) => !shown)}>
              <QrCode className="h-4 w-4" aria-hidden /> {showQr ? S.hideQr : S.showQr}
            </Button>
            <Button size="sm" variant="outline" data-testid="group-invite-reset" disabled={busy} onClick={() => setAsking("reset")}>
              <RefreshCw className="h-4 w-4" aria-hidden /> {S.reset}
            </Button>
            <Button size="sm" variant="ghost" data-testid="group-invite-off" disabled={busy} onClick={() => setAsking("off")}>
              {S.off}
            </Button>
          </div>
          {qr && (
            <svg
              viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
              className="mt-3 h-44 w-44 rounded-lg bg-white p-1"
              role="img"
              aria-label={S.qrLabel}
              data-testid="group-invite-qr"
            >
              <path d={qrPath(qr)} fill="#000" />
            </svg>
          )}
        </>
      )}
      {error && (
        <p className="mt-2 text-xs text-destructive" role="alert" data-testid="group-invite-error">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking === "reset"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={S.resetTitle}
        description={S.resetBody}
        confirmLabel={S.resetConfirm}
        onConfirm={reset}
      />
      <ConfirmDialog
        open={asking === "off"}
        onOpenChange={(open) => !open && setAsking(null)}
        title={S.offTitle}
        description={S.offBody}
        confirmLabel={S.offConfirm}
        onConfirm={turnOff}
      />
    </div>
  );
}
