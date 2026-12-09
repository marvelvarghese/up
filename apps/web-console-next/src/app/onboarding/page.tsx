"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pickAccountBillingOrg } from "@/components/billing/account-org";
import { PendingInvitations, useMyInvitations } from "@/components/up/invitations";
import { UpMark } from "@/components/up/up-mark";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-async";
import { useApiQuery, qk } from "@/lib/query";
import { wrap } from "@/lib/api";
import { brandName } from "@/lib/app-config";
import { defaultOrgDestination, readLastOrgSlug, writeLastOrgSlug } from "@/lib/last-org";

/**
 * The first screen for an account that belongs to no workspace: join one it
 * was invited to, or start one.
 *
 * Up has no view without a workspace, so the messenger sends such an account
 * here, and this page forwards anyone who already has one. Starting a
 * workspace asks for a name and nothing else: it is created on the free plan,
 * and its creator is its owner. (The baseline console's multi-step flow, with
 * a plan and a Git starting point, is still in components/orgs; nothing links
 * to it.)
 */
export default function OnboardingPage() {
  const ready = useRequireAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const { client, setToken } = useSession();
  const orgs = useApiQuery(
    qk.orgs(),
    () => wrap(async () => (await client.organizations.list()).organizations),
    { enabled: ready },
  );
  // Asked only once the account is known to have no workspace: everyone else
  // is forwarded and finds their invitations under "Workspaces".
  const invitations = useMyInvitations(ready && orgs.data?.length === 0);

  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Already in a workspace: go to the remembered one, else the first created.
  const onboarded = (orgs.data?.length ?? 0) > 0;
  React.useEffect(() => {
    if (!orgs.data || orgs.data.length === 0) return;
    const last = readLastOrgSlug();
    const slug = orgs.data.some((o) => o.slug === last) ? last : pickAccountBillingOrg(orgs.data)!.slug;
    router.replace(defaultOrgDestination(slug));
  }, [orgs.data, router]);

  const trimmed = name.trim();
  const valid = trimmed.length >= 2 && trimmed.length <= 64;

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const created = await wrap(async () => (await client.organizations.create({ name: trimmed })).organization);
    if (!created.ok) {
      setBusy(false);
      setError(created.error.message);
      return;
    }
    writeLastOrgSlug(created.data.slug);
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    router.replace(defaultOrgDestination(created.data.slug));
  };

  const loading = !ready || orgs.loading || onboarded;
  const hasInvitations = (invitations.data?.length ?? 0) > 0;

  return (
    <div className="min-h-dvh bg-up-thread" data-testid="onboarding">
      <header className="mx-auto flex h-14 w-full max-w-md items-center justify-between px-4">
        <div className="flex items-center gap-2.5">
          <UpMark className="h-7 w-7" />
          <span className="text-sm font-semibold tracking-tight">{brandName()}</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setToken(null);
            router.replace("/login");
          }}
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </Button>
      </header>

      <main className="mx-auto w-full max-w-md space-y-6 px-4 pb-16 pt-6">
        {loading ? (
          <p className="pt-10 text-center text-sm text-muted-foreground" role="status">
            Opening {brandName()}…
          </p>
        ) : orgs.error ? (
          <div className="rounded-2xl border bg-card p-6">
            <h1 className="text-lg font-semibold tracking-tight">Couldn&apos;t load your account</h1>
            <p className="mt-2 text-sm text-muted-foreground">{orgs.error.message}</p>
            <Button className="mt-4" onClick={orgs.reload}>
              Try again
            </Button>
          </div>
        ) : (
          <>
            {hasInvitations && (
              <div className="rounded-2xl border bg-card p-6">
                <PendingInvitations heading="You've been invited" />
              </div>
            )}
            <form onSubmit={(event) => void create(event)} className="rounded-2xl border bg-card p-6" noValidate>
              <h1 className="text-lg font-semibold tracking-tight">
                {hasInvitations ? "Or start your own workspace" : "Start a workspace"}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                A workspace is a closed group: only people you invite can join it, and only they can read what is said
                in it. You can invite them next.
              </p>
              <div className="mt-4 space-y-1.5">
                <Label htmlFor="workspace-name">Workspace name</Label>
                <Input
                  id="workspace-name"
                  value={name}
                  maxLength={64}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Family, a team, a club…"
                  data-testid="workspace-name-input"
                  autoFocus={!hasInvitations}
                />
              </div>
              {error && (
                <p role="alert" className="mt-3 text-sm text-destructive" data-testid="onboarding-error">
                  {error}
                </p>
              )}
              <Button type="submit" className="mt-4" loading={busy} disabled={!valid} data-testid="create-workspace">
                Create workspace
              </Button>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
