"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { wrap } from "@/lib/api";
import { qk } from "@/lib/query";
import { useSession } from "@/lib/session";
import { joinLink } from "@/lib/up/routes";
import { useWorkspace } from "./workspace-context";

/** What an invited person is: the least a workspace role can be and still use messaging. */
export const INVITED_ROLE = "viewer" as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Sent {
  email: string;
  /** The link to hand over, when the server returned the invitation's token. */
  link: string | null;
}

/**
 * "Invite people": one email address, one role (Member). The server emails
 * the invitation; where it also returns the one-time token (stage does), the
 * dialog shows the link so it can be passed on by hand.
 */
export function InviteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { org } = useWorkspace();
  const { client } = useSession();
  const qc = useQueryClient();
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState<Sent | null>(null);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (open) return;
    setEmail("");
    setError(null);
    setSent(null);
    setCopied(false);
  }, [open]);

  const valid = EMAIL_RE.test(email.trim());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const address = email.trim();
    const result = await wrap(() => client.memberships.createInvitation(org.id, { email: address, role: INVITED_ROLE }));
    setBusy(false);
    if (!result.ok) {
      setError(
        result.error.code === "not_found" || result.error.code === "forbidden"
          ? "Only this workspace's owners and admins can invite people."
          : result.error.message,
      );
      return;
    }
    void qc.invalidateQueries({ queryKey: qk.invitations(org.id) });
    const token = result.data.delivery?.token;
    setSent({
      email: address,
      link: token && typeof window !== "undefined" ? joinLink(window.location.origin, { orgId: org.id, token }) : null,
    });
  };

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="invite-dialog">
        <DialogHeader>
          <DialogTitle>Invite people</DialogTitle>
          <DialogDescription>
            They join {org.name} as a member: they can message everyone here and see who is in the workspace.
          </DialogDescription>
        </DialogHeader>
        {sent ? (
          <div className="space-y-3" data-testid="invite-sent">
            <p className="text-sm">
              Invitation sent to <strong>{sent.email}</strong>. They sign in with that address to join.
            </p>
            {sent.link && (
              <div className="space-y-1.5">
                <Label htmlFor="invite-link">Or send them this link yourself</Label>
                <div className="flex gap-2">
                  <Input id="invite-link" readOnly value={sent.link} data-testid="invite-link" className="font-mono text-xs" />
                  <Button type="button" variant="outline" onClick={() => void copy(sent.link!)}>
                    {copied ? <Check /> : <Copy />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">The link works once, for that address only.</p>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setSent(null)}>
                Invite someone else
              </Button>
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="invite-email">Email address</Label>
              <Input
                id="invite-email"
                type="email"
                autoComplete="off"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                data-testid="invite-email"
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive" data-testid="invite-error">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} disabled={!valid} data-testid="invite-submit">
                Send invitation
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
