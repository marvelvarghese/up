"use client";

import * as React from "react";
import Link from "next/link";
import { CircleDashed, MessageCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { settingsPath, statusPath, workspacePath } from "@/lib/up/routes";
import { PersonAvatar } from "./avatar";
import { useConversations } from "./messenger-provider";
import { useUnseenStatus } from "./status-provider";
import { useWorkspace } from "./workspace-context";

type Tab = "chats" | "status" | "settings";

function useUnreadChats(): number {
  const conversations = useConversations();
  return (conversations ?? []).filter((conversation) => conversation.last && conversation.unread > 0).length;
}

/**
 * Phones (UP7): WhatsApp's bottom tab bar, two tabs, Chats (with the count of
 * unread chats) and Status (with a dot while something is unseen). Settings
 * stays behind the avatar.
 */
export function TabBar({ active }: { active: Tab }) {
  const { org } = useWorkspace();
  const unread = useUnreadChats();
  const unseen = useUnseenStatus();
  return (
    <nav
      aria-label="Up"
      data-testid="tab-bar"
      className="flex shrink-0 border-t bg-up-pane pb-[env(safe-area-inset-bottom)] wide:hidden"
    >
      <TabLink href={workspacePath(org.slug)} label="Chats" active={active === "chats"} testid="tab-chats" badge={unread > 0 ? String(unread) : null}>
        <MessageCircle />
      </TabLink>
      <TabLink href={statusPath(org.slug)} label="Status" active={active === "status"} testid="tab-status" dot={unseen > 0}>
        <CircleDashed />
      </TabLink>
    </nav>
  );
}

function TabLink({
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
      data-testid={testid}
      aria-current={active ? "page" : undefined}
      className="flex flex-1 flex-col items-center gap-1 pb-2 pt-2.5 text-[12px] font-medium outline-none focus-visible:bg-up-row"
    >
      <span
        className={cn(
          "relative grid h-8 w-16 place-items-center rounded-full transition-colors [&_svg]:h-[22px] [&_svg]:w-[22px]",
          active ? "bg-up-accent-soft text-up-accent" : "text-muted-foreground",
        )}
      >
        {children}
        {badge && (
          <span className="absolute -top-1 left-9 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-up-accent px-1 text-[10px] font-semibold leading-none text-up-accent-foreground" data-testid={`${testid}-badge`}>
            {badge}
          </span>
        )}
        {dot && <span className="absolute right-4 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-up-pane bg-up-accent" data-testid={`${testid}-dot`} />}
      </span>
      <span className={active ? "text-foreground" : "text-muted-foreground"}>{label}</span>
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
      <RailLink href={workspacePath(org.slug)} label="Chats" active={active === "chats"} testid="rail-chats" badge={unread > 0 ? String(unread) : null}>
        <MessageCircle />
      </RailLink>
      <RailLink href={statusPath(org.slug)} label="Status" active={active === "status"} testid="rail-status" dot={unseen > 0}>
        <CircleDashed />
      </RailLink>
      <div className="flex-1" />
      <Link
        href={settingsPath(org.slug)}
        aria-label="Settings"
        title="Settings"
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
