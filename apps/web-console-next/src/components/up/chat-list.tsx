"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EllipsisVertical, LogOut, MessageSquarePlus, Search, Settings, UserPlus, Users, ArrowLeftRight } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { CHAT_FILTERS, personIsNamed, personName, roleLabel, visiblePeople, type ChatFilter, type Person } from "@/lib/up/people";
import { chatPath, settingsPath } from "@/lib/up/routes";
import { PersonAvatar } from "./avatar";
import { InviteDialog } from "./invite-dialog";
import { NewChatDialog } from "./new-chat-dialog";
import { WorkspacesDialog } from "./workspaces-dialog";
import { usePeople, useWorkspace } from "./workspace-context";

/**
 * The left pane (design §3.2): the member's avatar, the workspace's name, new
 * chat and the overflow menu; search; the filter chips; the list.
 *
 * Conversations do not exist on the server yet, so the list is the
 * workspace's other people: each row opens the conversation pane for that
 * person. UP3 turns the rows into conversations with previews, times and
 * unread counts.
 */
export function ChatListPane({ activeChatId }: { activeChatId: string | null }) {
  const { org, user } = useWorkspace();
  const { setToken } = useSession();
  const router = useRouter();
  const people = usePeople(org.id);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<ChatFilter>("all");
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [newChatOpen, setNewChatOpen] = React.useState(false);
  const [workspacesOpen, setWorkspacesOpen] = React.useState(false);

  const rows = React.useMemo(
    () => visiblePeople(people.data?.people ?? [], { selfId: user.id, query, filter }),
    [people.data, user.id, query, filter],
  );
  const others = (people.data?.people ?? []).filter((person) => person.userId !== user.id);
  const self = { userId: user.id, displayName: user.displayName, email: user.email };

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <Link
          href={settingsPath(org.slug)}
          aria-label="Settings"
          title="Settings"
          data-testid="open-settings"
          className="rounded-full outline-none ring-offset-2 ring-offset-up-pane focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PersonAvatar person={self} size="sm" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight" data-testid="workspace-name">
          {org.name}
        </h1>
        <IconButton label="New chat" data-testid="new-chat" onClick={() => setNewChatOpen(true)}>
          <MessageSquarePlus />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="Menu" data-testid="overflow-menu">
              <EllipsisVertical />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]">
            <DropdownMenuItem data-testid="menu-invite" onSelect={() => setInviteOpen(true)}>
              <UserPlus className="h-4 w-4 opacity-70" /> Invite people
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="menu-workspaces" onSelect={() => setWorkspacesOpen(true)}>
              <ArrowLeftRight className="h-4 w-4 opacity-70" /> Workspaces
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push(settingsPath(org.slug))}>
              <Settings className="h-4 w-4 opacity-70" /> Settings
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                setToken(null);
                router.replace("/login");
              }}
            >
              <LogOut className="h-4 w-4 opacity-70" /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div className="shrink-0 px-3 pb-2">
        <label className="relative block">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
            data-testid="chat-search"
            className="h-9 w-full rounded-full border border-transparent bg-up-row pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-up-accent"
          />
        </label>
        <div className="mt-2 flex gap-1.5" role="tablist" aria-label="Filter chats">
          {CHAT_FILTERS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={filter === chip.id}
              data-testid={`filter-${chip.id}`}
              onClick={() => setFilter(chip.id)}
              className={cn(
                "h-7 rounded-full px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                filter === chip.id
                  ? "bg-up-accent-soft text-up-accent"
                  : "bg-up-row text-muted-foreground hover:text-foreground",
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto" data-testid="chat-list">
        {people.loading ? (
          <div className="space-y-1 px-3 py-1" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 py-2">
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-44" />
                </div>
              </div>
            ))}
          </div>
        ) : people.error ? (
          <ListNote testid="people-error" title="Couldn't load the people here">
            <p>
              {people.error.code === "not_found" || people.error.code === "forbidden"
                ? "This workspace's server only lists its people to owners and admins for now."
                : people.error.message}
            </p>
            <Button size="sm" variant="outline" className="mt-3" onClick={people.reload}>
              Try again
            </Button>
          </ListNote>
        ) : filter === "unread" ? (
          <ListNote testid="list-empty" title="No unread chats">
            <p>Messages arrive with the next milestone. There is nothing to catch up on yet.</p>
          </ListNote>
        ) : filter === "groups" ? (
          <ListNote testid="list-empty" title="No groups yet">
            <p>Group chats come in a later milestone.</p>
          </ListNote>
        ) : others.length === 0 ? (
          <ListNote testid="list-empty" title="Nobody else is here yet">
            <p>Invite the people you want to talk to. They appear here once they join.</p>
            <Button size="sm" className="mt-3" onClick={() => setInviteOpen(true)}>
              <UserPlus /> Invite people
            </Button>
          </ListNote>
        ) : rows.length === 0 ? (
          <ListNote testid="list-empty" title="No one matches">
            <p>Nobody here is called “{query.trim()}”.</p>
          </ListNote>
        ) : (
          <ul className="px-1.5 pb-20 wide:pb-2">
            {rows.map((person) => (
              <li key={person.userId}>
                <PersonRow person={person} href={chatPath(org.slug, person.userId)} active={person.userId === activeChatId} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Phones: the round new-chat button, bottom right of the list (§3.1). */}
      <button
        type="button"
        aria-label="New chat"
        data-testid="new-chat-fab"
        onClick={() => setNewChatOpen(true)}
        className="absolute bottom-[calc(env(safe-area-inset-bottom)+1.25rem)] right-5 grid h-14 w-14 place-items-center rounded-full bg-up-accent text-up-accent-foreground shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 wide:hidden"
      >
        <MessageSquarePlus className="h-6 w-6" />
      </button>

      <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <NewChatDialog
        open={newChatOpen}
        onOpenChange={setNewChatOpen}
        people={others}
        onInvite={() => {
          setNewChatOpen(false);
          setInviteOpen(true);
        }}
      />
      <WorkspacesDialog open={workspacesOpen} onOpenChange={setWorkspacesOpen} />
    </>
  );
}

export function PersonRow({
  person,
  href,
  active,
  onNavigate,
}: {
  person: Person;
  href: string;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={href}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      data-testid="chat-row"
      data-user-id={person.userId}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-lg px-2.5 py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        active ? "bg-up-accent-soft" : "hover:bg-up-row",
      )}
    >
      <PersonAvatar person={person} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium leading-5">{personName(person)}</span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">
          {personIsNamed(person) && person.email ? person.email : roleLabel(person.role)}
        </span>
      </span>
    </Link>
  );
}

function ListNote({ title, children, testid }: { title: string; children: React.ReactNode; testid: string }) {
  return (
    <div className="px-6 py-10 text-center" data-testid={testid}>
      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-up-row text-muted-foreground">
        <Users className="h-5 w-5" aria-hidden />
      </div>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{children}</div>
    </div>
  );
}

export const IconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }
>(({ label, className, children, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    aria-label={label}
    title={label}
    className={cn(
      "grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:h-5 [&_svg]:w-5",
      className,
    )}
    {...props}
  >
    {children}
  </button>
));
IconButton.displayName = "IconButton";
