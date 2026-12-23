"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { CircleDashed, MessageCircle, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { isChatUnread } from "@/lib/up/flow/chat-sync";
import { tapFeedback } from "@/lib/up/native-shell";
import { navStyle, upPlatform, type NavStyle } from "@/lib/up/platform";
import { settingsPath, statusPath, workspacePath } from "@/lib/up/routes";
import { PersonAvatar } from "./avatar";
import { useConversations } from "./messenger-provider";
import { useUnseenStatus } from "./status-provider";
import { useWorkspace } from "./workspace-context";

type Tab = "chats" | "status" | "settings";

function useUnreadChats(): number {
  const conversations = useConversations();
  return (conversations ?? []).filter((conversation) => conversation.last && isChatUnread(conversation)).length;
}

/** Apple's or Material's navigation, decided once on the client (UP-23). */
export function useNavStyle(): NavStyle {
  return React.useSyncExternalStore(
    noopSubscribe,
    () => navStyle(upPlatform(), navigator.userAgent),
    () => "android",
  );
}

function noopSubscribe(): () => void {
  return () => {};
}

/**
 * Phones (UP7, UP-23): three tabs, Chats (with the count of unread chats),
 * Status (with a dot while something is unseen) and Settings, drawn as the
 * platform draws its own. On Apple's, a floating translucent bar with the
 * icon over its label; on Android, Material's flat navigation bar with a pill
 * behind the active icon. Both are 80 px from the bottom edge, so what sits
 * above them (the new-chat button) has one place on either.
 */
export function TabBar({ active }: { active: Tab }) {
  const { org } = useWorkspace();
  const unread = useUnreadChats();
  const unseen = useUnseenStatus();
  const style = useNavStyle();
  const tabs = (
    <>
      <TabLink style={style} href={workspacePath(org.slug)} label={t("nav.chats")} active={active === "chats"} testid="tab-chats" badge={unread > 0 ? String(unread) : null} icon={MessageCircle} />
      <TabLink style={style} href={statusPath(org.slug)} label={t("nav.status")} active={active === "status"} testid="tab-status" dot={unseen > 0} icon={CircleDashed} />
      <TabLink style={style} href={settingsPath(org.slug)} label={t("common.settings")} active={active === "settings"} testid="tab-settings" icon={SlidersHorizontal} />
    </>
  );
  if (style === "ios") {
    return (
      <nav
        aria-label="Up"
        data-testid="tab-bar"
        data-style="ios"
        className="shrink-0 bg-up-pane px-4 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-2 wide:hidden"
      >
        <div className="flex h-[60px] rounded-full bg-up-pane/80 p-1 shadow-[0_6px_20px_hsl(var(--foreground)/0.10),0_0_0_1px_hsl(var(--foreground)/0.07)] backdrop-blur-xl backdrop-saturate-150">
          {tabs}
        </div>
      </nav>
    );
  }
  return (
    <nav
      aria-label="Up"
      data-testid="tab-bar"
      data-style="android"
      className="flex h-[calc(80px+env(safe-area-inset-bottom))] shrink-0 bg-up-row pb-[env(safe-area-inset-bottom)] wide:hidden"
    >
      {tabs}
    </nav>
  );
}

function TabLink({
  style,
  href,
  label,
  active,
  testid,
  badge = null,
  dot = false,
  icon: Icon,
}: {
  style: NavStyle;
  href: string;
  label: string;
  active: boolean;
  testid: string;
  badge?: string | null;
  dot?: boolean;
  icon: LucideIcon;
}) {
  const marks = (
    <>
      {badge && (
        <span
          className={cn(
            "absolute grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[11px] font-semibold leading-none text-destructive-foreground",
            style === "ios" ? "-top-1.5 left-4" : "-top-1 left-9",
          )}
          data-testid={`${testid}-badge`}
        >
          {badge}
        </span>
      )}
      {dot && <span className={cn("absolute h-2.5 w-2.5 rounded-full border-2 bg-up-accent", style === "ios" ? "-right-1 -top-0.5 border-up-pane" : "right-4 top-0.5 border-up-row")} data-testid={`${testid}-dot`} />}
    </>
  );
  if (style === "ios") {
    return (
      <Link
        href={href}
        data-testid={testid}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          if (!active) tapFeedback();
        }}
        className={cn(
          "flex flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] leading-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          active ? "bg-up-accent-soft font-semibold text-up-accent" : "font-medium text-muted-foreground",
        )}
      >
        <span className="relative">
          <Icon className="h-6 w-6" fill={active && Icon === MessageCircle ? "currentColor" : "none"} aria-hidden />
          {marks}
        </span>
        {label}
      </Link>
    );
  }
  return (
    <Link
      href={href}
      data-testid={testid}
      aria-current={active ? "page" : undefined}
      onClick={() => {
          if (!active) tapFeedback();
        }}
      className="flex flex-1 flex-col items-center gap-1 pt-3 text-[12px] leading-4 outline-none focus-visible:bg-up-accent-soft/50"
    >
      <span
        className={cn(
          "relative grid h-8 w-16 place-items-center rounded-full transition-colors",
          active ? "bg-up-accent-soft text-up-accent" : "text-muted-foreground",
        )}
      >
        <Icon className="h-6 w-6" fill={active && Icon === MessageCircle ? "currentColor" : "none"} aria-hidden />
        {marks}
      </span>
      <span className={active ? "font-bold text-foreground" : "font-medium text-muted-foreground"}>{label}</span>
    </Link>
  );
}

/** Wide screens (UP7): a narrow rail on the left, like WhatsApp's desktop app. */
export function NavRail({ active }: { active: Tab }) {
  const { org, user } = useWorkspace();
  const unread = useUnreadChats();
  const unseen = useUnseenStatus();
  const self = { userId: user.id, displayName: user.displayName, email: user.email, photo: user.photo ?? null };
  return (
    <nav aria-label="Up" data-testid="nav-rail" className="hidden w-16 shrink-0 flex-col items-center gap-1 border-r bg-up-row/60 py-3 wide:flex">
      <RailLink href={workspacePath(org.slug)} label={t("nav.chats")} active={active === "chats"} testid="rail-chats" badge={unread > 0 ? String(unread) : null}>
        <MessageCircle />
      </RailLink>
      <RailLink href={statusPath(org.slug)} label={t("nav.status")} active={active === "status"} testid="rail-status" dot={unseen > 0}>
        <CircleDashed />
      </RailLink>
      <div className="flex-1" />
      <Link
        href={settingsPath(org.slug)}
        aria-label={t("common.settings")}
        title={t("common.settings")}
        data-testid="rail-settings"
        className={cn(
          "rounded-full outline-none ring-offset-2 ring-offset-up-row focus-visible:ring-2 focus-visible:ring-ring",
          active === "settings" && "ring-2 ring-up-accent",
        )}
      >
        <PersonAvatar person={self} size="sm" />
      </Link>
    </nav>
  );
}

function RailLink({
  href,
  label,
  active,
  testid,
  badge = null,
  dot = false,
  children,
}: {
  href: string;
  label: string;
  active: boolean;
  testid: string;
  badge?: string | null;
  dot?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      data-testid={testid}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative grid h-10 w-10 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:h-[22px] [&_svg]:w-[22px]",
        active ? "bg-up-accent-soft text-up-accent" : "text-muted-foreground hover:bg-up-row hover:text-foreground",
      )}
    >
      {children}
      {badge && (
        <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-up-accent px-1 text-[10px] font-semibold leading-none text-up-accent-foreground">
          {badge}
        </span>
      )}
      {dot && <span className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full border-2 border-up-row bg-up-accent" data-testid={`${testid}-dot`} />}
    </Link>
  );
}
