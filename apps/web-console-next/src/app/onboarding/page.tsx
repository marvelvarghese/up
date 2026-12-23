"use client";

import { useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { InvitationCards, WorkspaceAvatar } from "@/components/auth/invitation-card";
import { PillButton } from "@/components/auth/steps";
import { pickAccountBillingOrg } from "@/components/billing/account-org";
import { useMyInvitations } from "@/components/up/invitations";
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
  useLanguage();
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
    <AuthFrame brand={brandName()} testId="onboarding">
      <div className="flex flex-1 flex-col px-5 pb-[max(env(safe-area-inset-bottom),1.5rem)] pt-[max(env(safe-area-inset-top),0.5rem)] wide:p-0">
        <div className="flex h-12 items-center justify-between wide:h-8">
          <span className="flex items-center gap-2 wide:invisible">
            <UpMark className="h-7 w-7" title="" />
            <span className="text-sm font-semibold tracking-tight">{brandName()}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setToken(null);
              router.replace("/login");
            }}
            className="-me-2 inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
          >
            <LogOut className="h-4 w-4" aria-hidden />
            {t("common.signOut")}
          </button>
        </div>

        <div className="mx-auto w-full max-w-md flex-1 pt-4">
          {loading ? (
            <p className="pt-16 text-center text-sm text-muted-foreground" role="status">
              {t("onboarding.opening", { brand: brandName() })}
            </p>
          ) : orgs.error ? (
            <div className="pt-10 text-center">
              <h1 className="text-xl font-semibold tracking-tight">{t("onboarding.couldntLoadYourAccount")}</h1>
              <p className="mt-2 text-sm text-muted-foreground">{orgs.error.message}</p>
              <PillButton type="button" className="mt-6" onClick={orgs.reload}>
                {t("common.tryAgain")}
              </PillButton>
            </div>
          ) : (
            <>
              {hasInvitations && (
                <>
                  <h1 className="mb-2 text-center text-xl font-semibold tracking-tight">{t("onboarding.youveBeenInvited")}</h1>
                  <p className="mb-6 text-balance text-center text-sm text-muted-foreground">
                    {t("onboarding.joinToMessageThePeopleThere")}
                  </p>
                  <InvitationCards />
                </>
              )}
              <form
                onSubmit={(event) => void create(event)}
                className={hasInvitations ? "mt-8 border-t pt-8" : "flex flex-col items-center pt-6"}
                noValidate
                aria-labelledby="start-title"
              >
                {!hasInvitations && <WorkspaceAvatar name={trimmed || null} />}
                {hasInvitations ? (
                  <h2 id="start-title" className="text-center text-base font-semibold tracking-tight">
                    {t("onboarding.orStartYourOwnWorkspace")}
                  </h2>
                ) : (
                  <h1 id="start-title" className="mt-5 text-center text-xl font-semibold tracking-tight">
                    {t("onboarding.startAWorkspace")}
                  </h1>
                )}
                <p className="mx-auto mt-2 max-w-[21rem] text-balance text-center text-sm leading-relaxed text-muted-foreground" id="workspace-help">
                  {t("onboarding.aWorkspaceIsAClosedGroup")}
                </p>
                <div className="mx-auto mt-6 w-full max-w-[19rem]">
                  <label htmlFor="workspace-name" className="block text-xs font-medium text-up-accent">
                    {t("onboarding.workspaceName")}
                  </label>
                  <input
                    id="workspace-name"
                    value={name}
                    maxLength={64}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t("onboarding.familyATeamAClub")}
                    data-testid="workspace-name-input"
                    aria-describedby="workspace-help"
                    autoFocus={!hasInvitations}
                    className="mt-1 h-11 w-full rounded-none border-0 border-b-2 border-up-accent bg-transparent px-0.5 text-base text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
                  />
                </div>
                {error && (
                  <p role="alert" className="mt-3 text-center text-sm text-destructive" data-testid="onboarding-error">
                    {error}
                  </p>
                )}
                <div className="mt-8 flex justify-center">
                  <PillButton type="submit" loading={busy} disabled={!valid} data-testid="create-workspace">
                    {t("onboarding.createWorkspace")}
                  </PillButton>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </AuthFrame>
  );
}
