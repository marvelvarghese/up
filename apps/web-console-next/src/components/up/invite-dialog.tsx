"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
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
import { countries as allCountries, guessCountry, parsePhone } from "@/lib/auth/phone";
import { useWorkspace } from "./workspace-context";

/** What an invited person is: the least a workspace role can be and still use messaging. */
export const INVITED_ROLE = "viewer" as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Sent {
  /** The address or number it went to, as shown. */
  email: string;
  byPhone: boolean;
  /** The link to hand over, when the server returned the invitation's token. */
  link: string | null;
}

/**
 * "Invite people": one mobile number or email address, one role (Member).
 * An email invitation is emailed; an invitation to a number is not texted
 * (up-phone PH-4): the server hands back its link to share, and the person
 * also finds it in Up when they sign in with that number. Where the server
 * returns the token for an email too (stage does), the link is shown as well.
 */
export function InviteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { org } = useWorkspace();
  const { client } = useSession();
  const qc = useQueryClient();
  const [email, setEmail] = React.useState("");
  const [by, setBy] = React.useState<"phone" | "email">("phone");
  const countryList = React.useMemo(() => allCountries(typeof navigator === "undefined" ? undefined : navigator.language), []);
  const [country, setCountry] = React.useState("US");
  React.useEffect(() => setCountry(guessCountry(navigator.languages ?? [navigator.language])), []);
  const [number, setNumber] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState<Sent | null>(null);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (open) return;
    setEmail("");
    setNumber("");
    setError(null);
    setSent(null);
    setCopied(false);
  }, [open]);

  const parsedPhone = by === "phone" ? parsePhone(country, number) : null;
  const valid = by === "phone" ? !!parsedPhone && !("problem" in parsedPhone) : EMAIL_RE.test(email.trim());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const phone = parsedPhone && !("problem" in parsedPhone) ? parsedPhone : null;
    const address = phone ? phone.display : email.trim();
    const result = await wrap(() =>
      client.memberships.createInvitation(
        org.id,
        phone ? { phone: phone.e164, role: INVITED_ROLE } : { email: address, role: INVITED_ROLE },
      ),
    );
    setBusy(false);
    if (!result.ok) {
      setError(
        result.error.code === "not_found" || result.error.code === "forbidden"
          ? t("inviteDialog.onlyThisWorkspacesOwnersAndAdmins")
          : result.error.message,
      );
      return;
    }
    void qc.invalidateQueries({ queryKey: qk.invitations(org.id) });
    const token = result.data.delivery?.token;
    setSent({
      email: address,
      byPhone: !!phone,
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
          <DialogTitle>{t("inviteDialog.invitePeople")}</DialogTitle>
          <DialogDescription>
            {t("inviteDialog.theyJoinAsAMemberThey", { name: org.name })}
          </DialogDescription>
        </DialogHeader>
        {sent ? (
          <div className="space-y-3" data-testid="invite-sent">
            <p className="text-sm">
              {rich(sent.byPhone ? "inviteDialog.invitedByPhone" : "inviteDialog.invitedByEmail", { b: (words) => <strong>{words}</strong> }, { to: sent.email })}
            </p>
            {sent.link && (
              <div className="space-y-1.5">
                <Label htmlFor="invite-link">{sent.byPhone ? t("inviteDialog.sendThemThisLink") : t("inviteDialog.orSendThemThisLinkYourself")}</Label>
                <div className="flex gap-2">
                  <Input id="invite-link" readOnly value={sent.link} data-testid="invite-link" className="font-mono text-xs" />
                  <Button type="button" variant="outline" onClick={() => void copy(sent.link!)}>
                    {copied ? <Check /> : <Copy />}
                    {copied ? t("common.copied") : t("common.copy")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("inviteDialog.theLinkWorksOnce")}</p>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setSent(null)}>
                {t("inviteDialog.inviteSomeoneElse")}
              </Button>
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t("common.done")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
            <div className="flex gap-1 rounded-full bg-muted p-1 text-sm" role="tablist" aria-label={t("inviteDialog.inviteBy")}>
              {(["phone", "email"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="tab"
                  aria-selected={by === option}
                  onClick={() => setBy(option)}
                  data-testid={`invite-by-${option}`}
                  className={
                    by === option
                      ? "flex-1 rounded-full bg-background px-3 py-1.5 font-medium shadow-sm"
                      : "flex-1 rounded-full px-3 py-1.5 text-muted-foreground"
                  }
                >
                  {option === "phone" ? t("inviteDialog.phoneNumber") : t("inviteDialog.email")}
                </button>
              ))}
            </div>
            {by === "phone" ? (
              <div className="space-y-1.5">
                <Label htmlFor="invite-phone">{t("inviteDialog.mobileNumber")}</Label>
                <div className="flex gap-2">
                  <select
                    aria-label={t("inviteDialog.country")}
                    value={country}
                    onChange={(event) => setCountry(event.currentTarget.value)}
                    data-testid="invite-country"
                    className="h-10 w-28 shrink-0 rounded-md border bg-background px-2 text-sm"
                  >
                    {countryList.map((c) => (
                      <option key={c.iso} value={c.iso}>{`${c.flag} +${c.dial} ${c.name}`}</option>
                    ))}
                  </select>
                  <Input
                    id="invite-phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    placeholder={t("inviteDialog.phoneNumber")}
                    value={number}
                    onChange={(event) => setNumber(event.target.value)}
                    data-testid="invite-phone"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="invite-email">{t("inviteDialog.emailAddress")}</Label>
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
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive" data-testid="invite-error">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" loading={busy} disabled={!valid} data-testid="invite-submit">
                {t("inviteDialog.sendInvitation")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
