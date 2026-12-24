"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  BellOff,
  ChevronDown,
  EllipsisVertical,
  LogOut,
  MessageSquarePlus,
  Pin,
  Search,
  Settings,
  UserPlus,
  Users,
  Megaphone,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { LinkStateLine } from "./link-state";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import type { ConversationRecord, StoredMessage } from "@/lib/up/message-store";
import type { NavStyle } from "@/lib/up/platform";
import { CHAT_FILTERS, personIsNamed, personName, roleLabel, visiblePeople, type ChatFilter, type Person } from "@/lib/up/people";
import { useShortcut } from "./flow/shortcuts";
import { listTime, unreadLabel, visibleConversations } from "@/lib/up/thread-layout";
import { chatPath, settingsPath, workspacePath } from "@/lib/up/routes";
import { blockedMessageLabel } from "@/lib/up/safety/blocks";
import { MentionMark, actionPreview } from "./actions/message-actions";
import { useLastPreview } from "./last-preview";
import { callPreview } from "./calls/call-notice";
import { GroupAvatar, PersonAvatar } from "./avatar";
import { InviteDialog } from "./invite-dialog";
import { useConversations, useMessenger } from "./messenger-provider";
import { NewGroupDialog } from "./new-group-dialog";
import { BroadcastListsDialog } from "./groups/broadcast-lists";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { Ticks } from "./ticks";
import { NewChatDialog } from "./new-chat-dialog";
import { WorkspacesDialog } from "./workspaces-dialog";
import { useIsBlocked } from "./safety/blocking";
import { usePeople, useWorkspace } from "./workspace-context";
import { mergeChatRows } from "@/lib/up/bot-chat-rows";
import { BotChatRow, BotChatsSection, useBotChatRows } from "./bot-chat-list";
import { ChatActionMenuItems, SwipeableChatRow, useChatActionHost } from "./flow/chat-row-actions";
import { chatMuted, type ChatActionId } from "@/lib/up/flow/chat-actions";
import { isChatUnread } from "@/lib/up/flow/chat-sync";
import { draftPreview, hasDraft } from "@/lib/up/flow/drafts";
import { requestJump } from "@/lib/up/flow/jump";
import { SearchAborted, scanMessages } from "@/lib/up/flow/search";
import { muteDescription } from "@/lib/up/flow/mute";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import { useNavStyle } from "./nav";

/**
 * The left pane (design §3.2): the member's avatar, the workspace's name, new
 * chat and the overflow menu; search; the filter chips; the list.
 *
 * The list is this browser's conversations, latest activity first, from the
 * encrypted message store: the server has no previews, times or unread
 * counts to give. People there is no chat with yet are reached from New chat,
 * or by searching.
 */
export function ChatListPane({ activeChatId, activeBot = null }: { activeChatId: string | null; activeBot?: string | null }) {
  const { org, user } = useWorkspace();
  const { setToken } = useSession();
  const router = useRouter();
  const people = usePeople(org.id);
  const conversations = useConversations();
  const { messenger, connection, reconnect, failed, notSaved, mesh } = useMessenger();
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<ChatFilter>("all");
  const [showArchived, setShowArchived] = React.useState(false);
  const [messageResults, setMessageResults] = React.useState<StoredMessage[]>([]);
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [newChatOpen, setNewChatOpen] = React.useState(false);
  // up-flow FL-8: the keys for search and for a new chat.
  const searchInput = React.useRef<HTMLInputElement>(null);
  useShortcut("search", () => {
    searchInput.current?.focus();
    searchInput.current?.select();
  });
  useShortcut("newChat", () => setNewChatOpen(true));
  const [newGroupOpen, setNewGroupOpen] = React.useState(false);
  const [broadcastOpen, setBroadcastOpen] = React.useState(false);
  const [workspacesOpen, setWorkspacesOpen] = React.useState(false);
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const everyone = people.data?.people ?? [];
  const others = everyone.filter((person) => person.userId !== user.id);
  const byId = React.useMemo(() => new Map(everyone.map((person) => [person.userId, person])), [everyone]);
  const personFor = React.useCallback(
    (userId: string | null): Person =>
      (userId ? byId.get(userId) : undefined) ?? {
        userId: userId ?? "usr_unknown",
        displayName: null,
        email: null,
        role: "viewer",
        joinedAt: "",
      },
    [byId],
  );
  const nameOf = React.useCallback(
    (conversation: ConversationRecord) =>
      conversation.kind === "group" ? (conversation.groupName || t("common.group")) : personName(personFor(conversation.peerUserId)),
    [personFor],
  );

  // Pin, mute, archive, mark as unread and delete (up-flow FL-1): one sheet and one confirmation for the list.
  const chatActions = useChatActionHost({
    conversations: conversations ?? [],
    nameOf,
    onDeleted: (conversation) => {
      // The deleted chat was open: back to the list.
      if (conversation.id === activeChatId || (conversation.kind === "direct" && conversation.peerUserId === activeChatId)) router.replace(workspacePath(org.slug));
    },
  });
  const swipeStyle = useNavStyle();

  // Bot chats sit in the list with every other chat (up-bots BT-10).
  const botChats = useBotChatRows({ filter, query, showArchived });
  const archivedCount = React.useMemo(
    () => (conversations ?? []).filter((c) => Boolean(c.archived)).length + botChats.archivedCount,
    [conversations, botChats.archivedCount],
  );
  React.useEffect(() => {
    if (showArchived && archivedCount === 0) setShowArchived(false);
  }, [showArchived, archivedCount]);

  // Local encrypted message search (UP6): zero network requests.
  React.useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !messenger) {
      setMessageResults([]);
      return;
    }
    // Batched, and dropped the moment the text changes (up-flow FL-4).
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      scanMessages(messenger.store, {
        conversationIds: messenger.store.conversations().map((conversation) => conversation.id),
        query: trimmed,
        limit: 30,
        signal: controller.signal,
      })
        .then((found) => setMessageResults(found.hits))
        .catch((error) => {
          if (!(error instanceof SearchAborted)) setMessageResults([]);
        });
    }, 120);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, messenger]);

  // The open chat's conversation, so it stays listed while it is still empty.
  const activeConversation =
    conversations?.find((conversation) => conversation.id === activeChatId || (conversation.kind === "direct" && conversation.peerUserId === activeChatId)) ?? null;
  const rows = React.useMemo(
    () => visibleConversations(conversations ?? [], { filter, query, activeId: activeConversation?.id ?? null, nameOf, showArchived }),
    [conversations, filter, query, activeConversation?.id, nameOf, showArchived],
  );
  // Searching also finds people there is no chat with yet.
  const talkedTo = new Set((conversations ?? []).filter((conversation) => conversation.last).map((conversation) => conversation.peerUserId));
  const peopleMatches =
    query.trim() && filter === "all"
      ? visiblePeople(others, { selfId: user.id, query, filter: "all" }).filter((person) => !talkedTo.has(person.userId))
      : [];
  const self = { userId: user.id, displayName: user.displayName, email: user.email, photo: user.photo ?? null };
  const loading = people.loading || conversations === null;

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-1 px-3 pt-safe wide:h-14">
        <Link
          href={settingsPath(org.slug)}
          aria-label={t("common.settings")}
          title={t("common.settings")}
          data-testid="open-settings"
          className="-ms-1.5 grid h-11 w-11 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring wide:ms-0 wide:h-auto wide:w-auto"
        >
          <PersonAvatar person={self} size="sm" />
        </Link>
        <span className="flex-1" aria-hidden />
        <IconButton label={t("chatList.newChat")} data-testid="new-chat" onClick={() => setNewChatOpen(true)}>
          <MessageSquarePlus />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label={t("chatList.menu")} data-testid="overflow-menu">
              <EllipsisVertical />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]">
            <DropdownMenuItem data-testid="menu-new-group" onSelect={() => setNewGroupOpen(true)}>
              <Users className="h-4 w-4 opacity-70" /> {t("chatList.newGroup")}
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="menu-broadcast" onSelect={() => setBroadcastOpen(true)}>
              <Megaphone className="h-4 w-4 opacity-70" /> {GROUP_STRINGS.broadcast.menu}
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="menu-invite" onSelect={() => setInviteOpen(true)}>
              <UserPlus className="h-4 w-4 opacity-70" /> {t("chatList.invitePeople")}
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="menu-workspaces" onSelect={() => setWorkspacesOpen(true)}>
              <ArrowLeftRight className="h-4 w-4 opacity-70" /> {t("chatList.workspaces")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => router.push(settingsPath(org.slug))}>
              <Settings className="h-4 w-4 opacity-70" /> {t("common.settings")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                setToken(null);
                router.replace("/login");
              }}
            >
              <LogOut className="h-4 w-4 opacity-70" /> {t("common.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* A large title, as on a phone's own apps, then how messages travel right now (UP-21). */}
      <div className="shrink-0 px-4 pb-3 pt-1">
        <h1 className="truncate text-[28px] font-bold leading-[34px] tracking-[-0.02em] wide:text-[22px] wide:leading-7" data-testid="workspace-name">
          {org.name}
        </h1>
        <LinkStateLine connection={connection} mesh={mesh} className="mt-0.5" />
      </div>
      {connection === "replaced" && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-up-accent-soft px-3 py-2 text-xs" data-testid="connection-replaced" role="status">
          <span className="flex-1">{t("chatList.upConnectedFromAnotherWindowSo")}</span>
          <Button size="sm" variant="outline" className="h-7" onClick={reconnect}>
            {t("chatList.useHere")}
          </Button>
        </div>
      )}
      {failed && (
        <div className="mx-3 mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="messages-unavailable" role="alert">
          {t("chatList.yourMessagesCouldNotBeOpened", { reason: failed })}
        </div>
      )}
      {notSaved && !failed && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="messages-not-saved" role="alert">
          <span className="flex-1">{t("chatList.newMessagesCantBeSavedOn")}</span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => window.location.reload()}>
            {t("chatList.reload")}
          </Button>
        </div>
      )}

      <div className="shrink-0 px-3 pb-2">
        <label className="relative block">
          <span className="sr-only">{t("common.search")}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("common.search")}
            ref={searchInput}
            data-testid="chat-search"
            className="h-10 w-full rounded-xl border border-transparent bg-up-row ps-9 pe-3 text-[16px] outline-none wide:h-9 wide:text-sm placeholder:text-muted-foreground focus-visible:border-up-accent"
          />
        </label>
        <div className="mt-2 flex gap-1.5" role="tablist" aria-label={t("chatList.filterChats")}>
          {CHAT_FILTERS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={filter === chip.id}
              data-testid={`filter-${chip.id}`}
              onClick={() => setFilter(chip.id)}
              className={cn(
                "h-8 rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                filter === chip.id
                  ? "bg-up-accent text-up-accent-foreground"
                  : "bg-up-row text-foreground/75 hover:text-foreground",
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto" data-testid="chat-list">
        {filter === "all" && !showArchived && <BotChatsSection query={query} activeBot={activeBot} />}
        {loading ? (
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
        ) : people.error && (conversations ?? []).length === 0 ? (
          <ListNote testid="people-error" title={t("chatList.couldntLoadThePeopleHere")}>
            <p>
              {people.error.code === "not_found" || people.error.code === "forbidden"
                ? t("chatList.thisWorkspacesServerOnlyListsIts")
                : people.error.message}
            </p>
            <Button size="sm" variant="outline" className="mt-3" onClick={people.reload}>
              {t("common.tryAgain")}
            </Button>
          </ListNote>
        ) : rows.length === 0 && botChats.visible.length === 0 && peopleMatches.length === 0 && messageResults.length === 0 && !(archivedCount > 0 && !showArchived && !query.trim()) ? (
          query.trim() ? (
            <ListNote testid="list-empty" title={t("chatList.noOneMatches")}>
              <p>{t("chatList.nothingInYourChatsMatches", { query: query.trim() })}</p>
            </ListNote>
          ) : filter === "unread" ? (
            <ListNote testid="list-empty" title={t("chatList.noUnreadChats")}>
              <p>{t("chatList.youreAllCaughtUp")}</p>
            </ListNote>
          ) : filter === "groups" ? (
            <ListNote testid="list-empty" title={t("chatList.noGroupsYet")}>
              <p>{t("chatList.startAGroupChatWithPeople", { name: org.name })}</p>
              {others.length > 0 && (
                <Button size="sm" className="mt-3" data-testid="start-group" onClick={() => setNewGroupOpen(true)}>
                  <Users /> {t("chatList.newGroup")}
                </Button>
              )}
            </ListNote>
          ) : others.length === 0 ? (
            <ListNote testid="list-empty" title={t("chatList.nobodyElseIsHereYet")}>
              <p>{t("chatList.inviteThePeopleYouWantTo")}</p>
              <Button size="sm" className="mt-3" onClick={() => setInviteOpen(true)}>
                <UserPlus /> {t("chatList.invitePeople")}
              </Button>
            </ListNote>
          ) : (
            <ListNote testid="list-empty" title={t("chatList.noChatsYet")}>
              <p>{t("chatList.startOneWithSomeoneIn", { name: org.name })}</p>
              <Button size="sm" className="mt-3" data-testid="start-chat" onClick={() => setNewChatOpen(true)}>
                <MessageSquarePlus /> {t("chatList.newChat")}
              </Button>
              <p className="mt-3 text-xs">
                {rich("chatList.haveABackup", {
                  a: (words) => (
                    <Link href={settingsPath(org.slug, "backup")} className="font-medium text-up-accent underline-offset-4 hover:underline" data-testid="restore-offer">
                      {words}
                    </Link>
                  ),
                })}
              </p>
            </ListNote>
          )
        ) : (
          <ul className="px-1.5 pb-20 wide:pb-2">
            {showArchived && !query.trim() && (
              <li className="mb-1">
                <button
                  type="button"
                  data-testid="archived-back"
                  onClick={() => setShowArchived(false)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold text-muted-foreground hover:bg-up-row hover:text-foreground"
                >
                  <ArrowLeft className="h-4 w-4" />
                  {t("chatList.archived", { count: archivedCount })}
                </button>
              </li>
            )}
            {!showArchived && !query.trim() && archivedCount > 0 && (
              <li className="mb-1">
                <button
                  type="button"
                  data-testid="archived-toggle"
                  onClick={() => setShowArchived(true)}
                  className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start text-sm font-medium text-foreground hover:bg-up-row"
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-row text-muted-foreground">
                    <Archive className="h-4 w-4" />
                  </span>
                  <span className="flex-1">{t("chatList.archived2")}</span>
                  <span className="text-xs font-medium text-muted-foreground" data-testid="archived-count">
                    {archivedCount}
                  </span>
                </button>
              </li>
            )}
            {mergeChatRows(rows, botChats.visible).map((entry) => {
              if (entry.kind === "bot") {
                return (
                  <li key={entry.chat.bot.id}>
                    <BotChatRow chat={entry.chat} now={now} swipeStyle={swipeStyle} active={activeBot?.toLowerCase() === entry.chat.bot.username.toLowerCase()} />
                  </li>
                );
              }
              const conversation = entry.conversation;
              const person = conversation.kind === "direct" ? personFor(conversation.peerUserId) : null;
              const senderName =
                conversation.kind === "group" && conversation.last?.kind === "text" && !conversation.last.mine && conversation.last.senderUserId
                  ? personName(personFor(conversation.last.senderUserId))
                  : null;
              return (
                <li key={conversation.id}>
                  <ConversationRow
                    conversation={conversation}
                    person={person}
                    senderName={senderName}
                    now={now}
                    href={chatPath(org.slug, conversation.kind === "direct" ? (conversation.peerUserId ?? conversation.id) : conversation.id)}
                    active={conversation.id === activeConversation?.id}
                    swipeStyle={swipeStyle}
                    onAction={messenger ? (id) => chatActions.act(conversation, id) : undefined}
                    onOpenActions={messenger ? () => chatActions.openSheet(conversation) : undefined}
                  />
                </li>
              );
            })}
            {messageResults.length > 0 && (
              <>
                <li className="px-2.5 pb-1 pt-3 text-xs font-medium text-muted-foreground" data-testid="search-message-results">
                  {t("chatList.messages")}
                </li>
                {messageResults.map((msg) => {
                  const conv = (conversations ?? []).find((c) => c.id === msg.conversationId);
                  if (!conv) return null;
                  const href = chatPath(org.slug, conv.kind === "direct" ? (conv.peerUserId ?? conv.id) : conv.id);
                  return (
                    <li key={msg.id}>
                      <Link
                        href={href}
                        onClick={() => requestJump(conv.id, msg.id)}
                        data-message-id={msg.id}
                        data-testid="search-message-hit"
                        className="block rounded-lg px-2.5 py-2 outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span dir="auto" className="up-line truncate text-sm font-medium">{nameOf(conv)}</span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">{listTime(msg.sortAt, now)}</span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{msg.body}</p>
                      </Link>
                    </li>
                  );
                })}
              </>
            )}
            {peopleMatches.length > 0 && (
              <>
                <li className="px-2.5 pb-1 pt-3 text-xs font-medium text-muted-foreground">{t("chatList.people")}</li>
                {peopleMatches.map((person) => (
                  <li key={person.userId}>
                    <PersonRow person={person} href={chatPath(org.slug, person.userId)} active={person.userId === activeChatId} />
                  </li>
                ))}
              </>
            )}
          </ul>
        )}
      </div>

      {/* Phones: the new-chat button, bottom right of the list (§3.1), above the tab bar. */}
      <button
        type="button"
        aria-label={t("chatList.newChat")}
        data-testid="new-chat-fab"
        onClick={() => setNewChatOpen(true)}
        className="absolute bottom-[calc(env(safe-area-inset-bottom)+6rem)] end-5 grid h-14 w-14 place-items-center rounded-2xl bg-up-accent text-up-accent-foreground shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 wide:hidden"
      >
        <MessageSquarePlus className="h-6 w-6" />
      </button>

      {chatActions.host}
      <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <NewChatDialog
        open={newChatOpen}
        onOpenChange={setNewChatOpen}
        people={others}
        onNewGroup={() => {
          setNewChatOpen(false);
          setNewGroupOpen(true);
        }}
        onInvite={() => {
          setNewChatOpen(false);
          setInviteOpen(true);
        }}
      />
      <NewGroupDialog open={newGroupOpen} onOpenChange={setNewGroupOpen} people={others} />
      <BroadcastListsDialog open={broadcastOpen} onOpenChange={setBroadcastOpen} people={others} />
      <WorkspacesDialog open={workspacesOpen} onOpenChange={setWorkspacesOpen} />
    </>
  );
}

/** One chat in the list (design §3.2): avatar, name, time, ticks and preview, unread pill. */
export function ConversationRow({
  conversation,
  person,
  senderName,
  href,
  active,
  now,
  swipeStyle = "android",
  onAction,
  onOpenActions,
}: {
  conversation: ConversationRecord;
  person: Person | null;
  senderName?: string | null;
  href: string;
  active: boolean;
  now: Date;
  /** How a swipe is drawn (up-flow FL-1): Apple's revealed buttons or Material's act-on-release. */
  swipeStyle?: NavStyle;
  /** Take one of the chat's actions; absent while the messenger is not ready. */
  onAction?: ((id: ChatActionId) => void) | undefined;
  /** A long-press on a touch screen: open the chat's actions. */
  onOpenActions?: (() => void) | undefined;
}) {
  const last = conversation.last;
  const worded = useLastPreview();
  const unread = isChatUnread(conversation);
  const isGroup = conversation.kind === "group";
  const pinned = Boolean(conversation.pinnedAt);
  const muted = chatMuted(conversation, now.getTime());
  const [menuOpen, setMenuOpen] = React.useState(false);
  const pointer = React.useRef("mouse");
  const title = isGroup ? (conversation.groupName || t("common.group")) : person ? personName(person) : t("common.chat");
  const lastText = last ? (callPreview(last) ?? actionPreview(last) ?? worded(last)) : "";
  // up-safety SF-1: a group's last message from someone the member blocked is not previewed.
  const lastBlocked = useIsBlocked(isGroup && last && !last.mine ? (last.senderUserId ?? null) : null);
  // What is typed and not sent shows in place of the last message, except in the chat that is open (FL-3).
  const draft = !active && hasDraft(conversation) ? draftPreview(conversation) : null;
  const preview = draft ?? (last ? (lastBlocked ? blockedMessageLabel() : senderName ? `${senderName}: ${lastText}` : lastText) : "");
  const row = (
    <div
      className="relative flex min-w-0 flex-1 items-center"
      onPointerDown={(event) => {
        pointer.current = event.pointerType;
      }}
      onContextMenu={(event) => {
        // A right-click opens the chat's menu; a finger's long-press opens the sheet (the swipe wrapper does that).
        if (!onAction) return;
        event.preventDefault();
        if (pointer.current === "mouse") setMenuOpen(true);
      }}
    >
      <Link
        href={href}
        draggable={false}
        data-testid="chat-row"
        data-conversation-id={conversation.id}
        data-kind={conversation.kind}
        data-user-id={person?.userId}
        data-pinned={pinned ? "true" : "false"}
        data-muted={muted ? "true" : "false"}
        data-unread={unread ? "true" : "false"}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2.5 py-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          // RC-4: on the selected row's tint the secondary text is a shade darker, to keep 4.5:1.
          active ? "bg-up-accent-soft [--muted-foreground:240_5%_36%] dark:[--muted-foreground:240_5%_66%]" : "hover:bg-up-row",
        )}
      >
        {isGroup ? (
          <GroupAvatar conversationId={conversation.id} photo={conversation.groupPhoto} size="lg" />
        ) : person ? (
          <PersonAvatar person={person} size="lg" />
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span dir="auto" className={cn("up-line min-w-0 flex-1 truncate text-[16px] leading-[22px] wide:text-[15px] wide:leading-5", unread ? "font-semibold" : "font-medium")} data-testid="chat-row-name">
              {title}
            </span>
            {last && (
              <span className={cn("shrink-0 text-[12px] leading-4 tabular-nums", unread ? "font-medium text-up-accent" : "text-muted-foreground")} data-testid="chat-row-time">
                {listTime(last.at, now)}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5">
            <span className="flex min-w-0 flex-1 items-center gap-1 text-[14px] leading-5 text-muted-foreground wide:text-[13px]">
              {!draft && last?.mine && last.status && <Ticks status={last.status} className="shrink-0" />}
              {draft && (
                <span className="shrink-0 font-medium text-up-accent" data-testid="chat-row-draft">
                  {FLOW_STRINGS.draftLabel}
                </span>
              )}
              <span dir="auto" className={cn("up-line min-w-0 flex-1 truncate", !draft && last?.kind !== "text" && "italic", unread && "font-medium text-foreground")} data-testid="chat-row-preview">
                {preview}
              </span>
            </span>
            {muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={muteDescription(conversation, now) ?? undefined} data-testid="chat-muted" />}
            {pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={t("chatList.pinned")} data-testid="chat-pinned" />}
            <MentionMark conversation={conversation} />
            {unread && (
              <span
                className={cn(
                  "grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold leading-none",
                  muted ? "bg-muted text-muted-foreground" : "bg-up-accent text-up-accent-foreground",
                )}
                data-testid="chat-row-unread"
                aria-label={conversation.unread > 0 ? t("chatList.unread", { count: conversation.unread }) : FLOW_STRINGS.markedUnread}
              >
                {conversation.unread > 0 ? unreadLabel(conversation.unread) : ""}
              </span>
            )}
          </span>
        </span>
      </Link>
      {onAction && (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            {/* A mouse's button: shown on hover, and not there at all on a phone or a touch screen, where it took taps meant for the row (FL-1). */}
            <button
              type="button"
              aria-label={FLOW_STRINGS.chatOptionsFor(title)}
              data-testid="chat-row-menu"
              className="absolute end-1.5 top-1/2 hidden h-7 w-7 -translate-y-1/2 place-items-center rounded-full bg-up-pane/90 text-muted-foreground opacity-0 shadow-sm outline-none transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:wide:grid"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            <ChatActionMenuItems conversation={conversation} onAction={onAction} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
  if (!onAction || !onOpenActions) return <div className="group relative flex items-center">{row}</div>;
  return (
    <SwipeableChatRow conversation={conversation} style={swipeStyle} onAction={onAction} onLongPress={onOpenActions}>
      {row}
    </SwipeableChatRow>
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
        // RC-4: on the selected row's tint the secondary text is a shade darker, to keep 4.5:1.
          active ? "bg-up-accent-soft [--muted-foreground:240_5%_36%] dark:[--muted-foreground:240_5%_66%]" : "hover:bg-up-row",
      )}
    >
      <PersonAvatar person={person} />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="up-line block truncate text-sm font-medium leading-5">{personName(person)}</span>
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
      "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors wide:h-9 wide:w-9 hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:h-5 [&_svg]:w-5",
      className,
    )}
    {...props}
  >
    {children}
  </button>
));
IconButton.displayName = "IconButton";
