"use client";

import { tellWorkerTheWords } from "@/lib/i18n/worker-words";
import { Localized, useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { LastOrgRecorder } from "@/components/shell/last-org-recorder";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { clearLastOrgSlug, readLastOrgSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-async";
import { paneVisibility, shellView, showsTabBar, workspacePath } from "@/lib/up/routes";
import { registerServiceWorker } from "@/lib/up/push";
import { forgetWorker, offlineLinkHref, pathSegments, tellWorkerWhatLoaded } from "@/lib/up/flow/offline-shell";
import { onPanicWipe } from "@/lib/up/panic-wipe";
import { OutsideSignals } from "./flow/outside-signals";
import { ShortcutsHost } from "./flow/shortcuts";
import { useRemembered } from "./flow/use-remembered";
import { ChatListPane } from "./chat-list";
import { ChatPanel } from "./contact-info";
import { ConversationPane, EmptyDetail, Splash } from "./conversation";
import { DeviceGate } from "./device-gate";
import { AddNumberGate } from "./add-number";
import { isPhonePlaceholderEmail } from "@saas/contracts/auth";
import { DeviceProvider } from "./device-provider";
import { MessengerProvider } from "./messenger-provider";
import { CallProvider } from "./calls/call-provider";
import { NavRail, TabBar } from "./nav";
import { PhotoProvider } from "./photos";
import { AttachmentProvider } from "./attachments";
import { StatusDetail, StatusListPane } from "./status-pane";
import { StatusProvider } from "./status-provider";
import { SettingsDetail, SettingsMenuPane } from "./settings";
import { UpMark } from "./up-mark";
import { AppLockGate } from "./safety/app-lock";
import { BlockListSync } from "./safety/blocking";
import { ReportHost } from "./safety/reporting";
import { WorkspaceProvider } from "./workspace-context";
import { BotConversationPane } from "./bot-conversation";
import { GroupJoinGate } from "./groups/join-gate";

/**
 * The signed-in home: Up, for one workspace (design §3.1).
 *
 * Resolves the workspace in the URL and the member, makes this browser a
 * device of theirs (the device gate), then shows the two panes. What each
 * pane holds comes from the URL alone, through `shellView`.
 */
export function WorkspaceShell({ orgSlug }: { orgSlug: string }) {
  useLanguage();
  const ready = useRequireAuth();
  const router = useRouter();
  const { client, setToken } = useSession();
  const orgsQuery = useApiQuery(
    qk.orgs(),
    () => wrap(async () => (await client.organizations.list()).organizations),
    { enabled: ready },
  );
  const liveProfile = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user), {
    enabled: ready,
  });
  // up-flow FL-6: with no network, Up starts from who the member was and where, the last time it started with one.
  const profile = { ...liveProfile, ...useRemembered("profile", "", liveProfile, ready) };
  const orgs = { ...orgsQuery, ...useRemembered("orgs", "", orgsQuery, ready) };

  const org = orgs.data?.find((candidate) => candidate.slug === orgSlug) ?? null;
  const noWorkspaces = orgs.data !== null && orgs.data.length === 0;

  // An account with no workspace has nothing to show: it creates or joins one.
  React.useEffect(() => {
    if (noWorkspaces) router.replace("/onboarding");
  }, [noWorkspaces, router]);

  // A remembered workspace that is gone must not be the landing place again.
  React.useEffect(() => {
    if (orgs.data && !org && readLastOrgSlug() === orgSlug) clearLastOrgSlug();
  }, [orgs.data, org, orgSlug]);

  // A session the server no longer accepts: back to sign-in.
  const unauthenticated = orgs.error?.code === "unauthenticated" || profile.error?.code === "unauthenticated";
  React.useEffect(() => {
    if (!unauthenticated) return;
    setToken(null);
    router.replace("/login");
  }, [unauthenticated, router, setToken]);

  if (!ready || orgs.loading || profile.loading || noWorkspaces || unauthenticated) return <Splash />;

  const error = orgs.error ?? profile.error;
  if (error || !profile.data) {
    return (
      <Notice title={t("shell.couldntOpenUp")} body={error?.message ?? t("shell.yourAccountCouldNotBeLoaded")}>
        <Button
          onClick={() => {
            orgs.reload();
            profile.reload();
          }}
        >
          {t("common.tryAgain")}
        </Button>
      </Notice>
    );
  }

  if (!org) {
    const other = orgs.data?.[0];
    return (
      <Notice
        title={t("shell.thisWorkspaceIsntYoursToOpen")}
        body={t("shell.itMayHaveBeenRemovedOr")}
      >
        {other && <Button onClick={() => router.replace(workspacePath(other.slug))}>{t("shell.open", { name: other.name })}</Button>}
      </Notice>
    );
  }

  // A phone-only account's email is a placeholder (up-phone): never shown.
  const user = isPhonePlaceholderEmail(profile.data.email) ? { ...profile.data, email: "" } : profile.data;
  return (
    <AppLockGate key={profile.data.id} userId={profile.data.id}>
    <AddNumberGate phones={profile.data.phones} userId={profile.data.id} onAdded={() => profile.reload()}>
    <WorkspaceProvider value={{ org, user }}>
      <PhotoProvider key={org.id} orgId={org.id}>
      <AttachmentProvider orgId={org.id}>
      <LastOrgRecorder />
      {/* Keyed: another workspace or member is another device and another store. */}
      <DeviceProvider key={`${org.id}:${profile.data.id}`} orgId={org.id} userId={profile.data.id}>
        <DeviceGate>
          <MessengerProvider>
            <BlockListSync />
            <ReportHost>
            <CallProvider>
            <StatusProvider>
              <Localized>
                <OutsideSignals />
                <ShortcutsHost orgSlug={org.slug} />
                <Panes orgSlug={org.slug} />
                <GroupJoinGate />
              </Localized>
            </StatusProvider>
            </CallProvider>
            </ReportHost>
          </MessengerProvider>
        </DeviceGate>
      </DeviceProvider>
        </AttachmentProvider>
      </PhotoProvider>
    </WorkspaceProvider>
    </AddNumberGate>
    </AppLockGate>
  );
}

function Panes({ orgSlug }: { orgSlug: string }) {
  // The view comes from the address itself (up-flow FL-6): the page the service worker answers
  // with no network was rendered for one address and has to show whichever was asked for.
  const pathname = usePathname();
  const segments = React.useMemo(() => pathSegments(pathname ?? "", orgSlug), [pathname, orgSlug]);
  const view = shellView(orgSlug, segments);
  const activeSection = view.detail.kind === "settings" && view.phonePane === "detail" ? view.detail.section : null;

  React.useEffect(() => {
    void registerServiceWorker().then(() => tellWorkerWhatLoaded());
    tellWorkerTheWords();
    // A panic wipe leaves no worker behind to keep files again.
    return onPanicWipe(forgetWorker);
  }, []);

  // With no network a link inside the workspace changes the address in place; the router would ask the server.
  React.useEffect(() => {
    const onClick = (event: MouseEvent) => {
      // Only under Next's router, which follows an address changed in place. The native apps'
      // router is in the page already and needs no server: their links are left alone.
      if (navigator.onLine || !("next" in window)) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const href = offlineLinkHref(event, anchor, window.location.origin, orgSlug);
      if (!href) return;
      event.preventDefault();
      if (href !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.pushState(null, "", href);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [orgSlug]);

  return (
    <div className="relative flex h-dvh overflow-hidden bg-up-thread text-foreground" data-testid="messenger-shell">
      <NavRail active={view.list} />
      <aside
        data-testid="list-pane"
        className={cn(
          paneVisibility("list", view.phonePane),
          "relative w-full flex-col bg-up-pane wide:w-[34%] wide:min-w-[300px] wide:max-w-[440px] wide:border-e",
        )}
      >
        {view.list === "chats" ? (
          <ChatListPane
            activeChatId={view.detail.kind === "chat" ? view.detail.chatId : null}
            activeBot={view.detail.kind === "bot" ? view.detail.username : null}
          />
        ) : view.list === "status" ? (
          <StatusListPane />
        ) : (
          <SettingsMenuPane active={activeSection ?? (view.detail.kind === "settings" ? view.detail.section : null)} />
        )}
        {showsTabBar(view) && <TabBar active={view.list} />}
      </aside>
      <main data-testid="detail-pane" className={cn(paneVisibility("detail", view.phonePane), "relative min-w-0 flex-1 flex-col")}>
        {view.detail.kind === "chat" ? (
          <ConversationPane key={view.detail.chatId} chatId={view.detail.chatId} backHref={workspacePath(orgSlug)} />
        ) : view.detail.kind === "bot" ? (
          <BotConversationPane key={view.detail.username} username={view.detail.username} backHref={workspacePath(orgSlug)} />
        ) : view.detail.kind === "status" ? (
          <StatusDetail />
        ) : view.detail.kind === "settings" ? (
          <SettingsDetail section={view.detail.section} backHref={view.backHref} />
        ) : (
          <EmptyDetail />
        )}
      </main>
      {view.detail.kind === "chat" && view.panel && (
        // The third pane: beside the chat from 1100 px, over its right side below that, the whole screen on a phone.
        <aside
          data-testid="panel-pane"
          className="fixed inset-0 z-30 flex flex-col bg-up-pane wide:absolute wide:border-s wide:inset-y-0 wide:start-auto wide:end-0 wide:w-[min(400px,60%)] wide:shadow-2xl min-[1100px]:static min-[1100px]:z-auto min-[1100px]:w-[30%] min-[1100px]:min-w-[320px] min-[1100px]:max-w-[420px] min-[1100px]:shadow-none"
        >
          <ChatPanel chatId={view.detail.chatId} panel={view.panel} backHref={view.backHref} />
        </aside>
      )}
    </div>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-up-thread px-4" data-testid="workspace-notice">
      <div className="w-full max-w-md rounded-2xl border bg-card p-6 text-center shadow-sm">
        <UpMark className="mx-auto mb-4 h-11 w-11" />
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{body}</p>
        {children && <div className="mt-5 flex justify-center gap-2">{children}</div>}
      </div>
    </div>
  );
}
