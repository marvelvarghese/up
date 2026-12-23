"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { BellOff, ChevronDown, LockOpen, Pin } from "lucide-react";
import type { BotChatSummary, PublicBot } from "@saas/contracts/bots";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import {
  applyBotChatPatch,
  botChatAsRecord,
  botChatMuted,
  botChatPatchFor,
  botChatUnread,
  visibleBotChats,
  type BotChatPatch,
} from "@/lib/up/bot-chat-rows";
import type { ChatActionId } from "@/lib/up/flow/chat-actions";
import { MUTE_CHOICES, muteUntil } from "@/lib/up/flow/mute";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import type { ChatFilter } from "@/lib/up/people";
import type { NavStyle } from "@/lib/up/platform";
import { botChatPath } from "@/lib/up/routes";
import { listTime, unreadLabel } from "@/lib/up/thread-layout";
import { BotAvatar } from "./bot-conversation";
import { ChatActionMenuItems, SwipeableChatRow } from "./flow/chat-row-actions";
import { useWorkspace } from "./workspace-context";

/** How often the list asks for the person's bot chats while it is on screen: a bot may write at any time. */
const BOT_CHATS_REFRESH_MS = 20_000;

/** The words a bot chat is marked with, in the list and in the chat. */
export const botNotEncrypted = () => t("botChatList.notEndToEndEncrypted");

function BotBadge() {
  return <span className="rounded bg-up-accent-soft px-1 text-[10px] font-semibold uppercase tracking-wide text-up-accent">{t("botChatList.bot")}</span>;
}

/**
 * The person's bot chats, for the chat list (up-bots BT-10): narrowed by the
 * list's chip and search, kept fresh while the list is on screen, and how
 * many of them are archived.
 */
export function useBotChatRows(options: { filter: ChatFilter; query: string; showArchived: boolean }): {
  visible: BotChatSummary[];
  archivedCount: number;
} {
  const { client } = useSession();
  const qc = useQueryClient();
  const chats = useApiQuery(qk.botChats(), () => wrap(async () => (await client.bots.listChats()).chats));
  React.useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void qc.invalidateQueries({ queryKey: qk.botChats() });
    };
    const timer = window.setInterval(refresh, BOT_CHATS_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [qc]);
  const all = chats.data;
  const { filter, query, showArchived } = options;
  return React.useMemo(
    () => ({
      visible: visibleBotChats(all ?? [], { filter, query, showArchived }),
      archivedCount: (all ?? []).filter((chat) => Boolean(chat.archived)).length,
    }),
    [all, filter, query, showArchived],
  );
}

/**
 * A bot chat in the chat list (BT-10), drawn as every other chat is: photo,
 * name, time, the last message, the unread count, and marks for muted and
 * pinned. It carries the "bot" badge and an open padlock, because it is not
 * end-to-end encrypted. It takes the same actions as any chat row, through
 * up-flow FL-1's own menu and swipe: a right-click or the button a mouse
 * shows, a swipe, or a long press. "Delete chat" clears the chat with the
 * bot, after asking.
 */
export function BotChatRow({ chat, active, now, swipeStyle }: { chat: BotChatSummary; active: boolean; now: Date; swipeStyle: NavStyle }) {
  const { org } = useWorkspace();
  const { client } = useSession();
  const qc = useQueryClient();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [choosingMute, setChoosingMute] = React.useState(false);
  const pointer = React.useRef("mouse");
  const bot = chat.bot;
  const unread = botChatUnread(chat);
  const muted = botChatMuted(chat, now.getTime());
  const pinned = Boolean(chat.pinnedAt);
  const record = React.useMemo(() => botChatAsRecord(chat), [chat]);

  const send = (patch: BotChatPatch) => {
    // Shown at once; the server's answer (or the next refresh) settles it.
    qc.setQueryData<BotChatSummary[]>(qk.botChats(), (current) =>
      current?.map((entry) => (entry.bot.id === bot.id ? applyBotChatPatch(entry, patch) : entry)),
    );
    void wrap(() => client.bots.updateChat(bot.id, patch)).then(() => qc.invalidateQueries({ queryKey: qk.botChats() }));
  };

  const act = (id: ChatActionId) => {
    const patch = botChatPatchFor(chat, id);
    if (patch === "clear") return setConfirmClear(true);
    // Muting asks for how long, as it does for every chat (up-flow FL-2); unmuting does not.
    if (id === "mute" && patch.mutedUntil) return setChoosingMute(true);
    send(patch);
  };

  const clear = async () => {
    await wrap(() => client.bots.leaveChat(bot.id));
    void qc.invalidateQueries({ queryKey: qk.botChats() });
  };

  return (
    <SwipeableChatRow conversation={record} style={swipeStyle} onAction={act} onLongPress={() => setMenuOpen(true)}>
      <div
        className="relative flex min-w-0 flex-1 items-center"
        onPointerDown={(event) => {
          pointer.current = event.pointerType;
        }}
        onContextMenu={(event) => {
          // A right-click opens the menu; a finger's long press does too, through the swipe wrapper.
          event.preventDefault();
          if (pointer.current === "mouse") setMenuOpen(true);
        }}
      >
        <Link
          href={botChatPath(org.slug, bot.username)}
          draggable={false}
          data-testid="bot-chat-row"
          data-bot={bot.username}
          data-pinned={pinned ? "true" : "false"}
          data-muted={muted ? "true" : "false"}
          data-unread={unread > 0 ? "true" : "false"}
          aria-current={active ? "page" : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2.5 py-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            active ? "bg-up-accent-soft" : "hover:bg-up-row",
          )}
        >
          <BotAvatar bot={bot} size={48} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-[16px] leading-[22px] wide:text-[15px] wide:leading-5", unread > 0 ? "font-semibold" : "font-medium")}>
                <span className="min-w-0 truncate" data-testid="bot-chat-row-name">
                  {bot.displayName}
                </span>
                <BotBadge />
                <LockOpen className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={botNotEncrypted()} data-testid="bot-chat-row-not-encrypted">
                  <title>{botNotEncrypted()}</title>
                </LockOpen>
              </span>
              <span className={cn("shrink-0 text-[12px] leading-4 tabular-nums", unread > 0 ? "font-medium text-up-accent" : "text-muted-foreground")} data-testid="bot-chat-row-time">
                {listTime(chat.lastMessageAt, now)}
              </span>
            </span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <span
                dir="auto"
                className={cn("up-line min-w-0 flex-1 truncate text-[14px] leading-5 text-muted-foreground wide:text-[13px]", unread > 0 && "font-medium text-foreground")}
                data-testid="bot-chat-row-preview"
              >
                {chat.lastText || `@${bot.username}`}
              </span>
              {muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={t("botChatList.muted")} data-testid="bot-chat-muted" />}
              {pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={t("botChatList.pinned")} data-testid="bot-chat-pinned" />}
              {unread > 0 && (
                <span
                  className={cn(
                    "grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold leading-none",
                    muted ? "bg-muted text-muted-foreground" : "bg-up-accent text-up-accent-foreground",
                  )}
                  data-testid="bot-chat-row-unread"
                  aria-label={t("botChatList.unread", { count: unread })}
                >
                  {unreadLabel(unread)}
                </span>
              )}
            </span>
          </span>
        </Link>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            {/* A mouse's button, shown on hover. On a touch screen it is there but unseen and untouchable: the menu a long press opens hangs from it. */}
            <button
              type="button"
              aria-label={FLOW_STRINGS.chatOptionsFor(bot.displayName)}
              data-testid="bot-chat-row-menu"
              className="pointer-events-none absolute end-1.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full bg-up-pane/90 text-muted-foreground opacity-0 shadow-sm outline-none transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:data-[state=open]:opacity-100"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]" data-testid="bot-chat-menu">
            <ChatActionMenuItems conversation={record} onAction={act} />
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={choosingMute} onOpenChange={setChoosingMute}>
          <DialogContent className="max-w-sm gap-3" data-testid="mute-dialog">
            <DialogHeader>
              <DialogTitle>{FLOW_STRINGS.muteTitle}</DialogTitle>
              <DialogDescription>{t("botChatList.aMutedBotChatShowsIts")}</DialogDescription>
            </DialogHeader>
            <ul>
              {MUTE_CHOICES.map((choice) => (
                <li key={choice.id}>
                  <button
                    type="button"
                    data-testid={`mute-${choice.id}`}
                    onClick={() => {
                      setChoosingMute(false);
                      send({ mutedUntil: muteUntil(choice.id, Date.now()) });
                    }}
                    className="flex min-h-12 w-full items-center rounded-xl px-3 text-start text-[16px] outline-none hover:bg-up-row focus-visible:bg-up-row wide:text-sm"
                  >
                    {choice.label}
                  </button>
                </li>
              ))}
            </ul>
          </DialogContent>
        </Dialog>
        <ConfirmDialog
          open={confirmClear}
          onOpenChange={setConfirmClear}
          title={t("botChatList.clearThisChat")}
          description={t("botChatList.yourMessagesWithAreDeletedFrom", { name: bot.displayName })}
          confirmLabel={t("botChatList.clearChat")}
          destructive
          onConfirm={() => clear()}
        />
      </div>
    </SwipeableChatRow>
  );
}

function BotSearchRow({ bot }: { bot: PublicBot }) {
  const { org } = useWorkspace();
  return (
    <li>
      <Link
        href={botChatPath(org.slug, bot.username)}
        data-testid="bot-search-row"
        data-bot={bot.username}
        className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BotAvatar bot={bot} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 truncate text-[15px] font-medium">
            {bot.displayName}
            <BotBadge />
          </span>
          <span dir="auto" className="up-line block truncate text-[13px] text-muted-foreground">{bot.about || `@${bot.username}`}</span>
        </span>
      </Link>
    </li>
  );
}

/**
 * Bots found by searching (up-bots BT-3): while the person searches for a
 * name that looks like a bot's (`@…` or `…bot`), the bots that match and
 * that they have no chat with yet. Their own bot chats are in the list with
 * every other chat (BT-10).
 */
export function BotChatsSection({ query }: { query: string; activeBot?: string | null }) {
  const { client } = useSession();
  const chats = useApiQuery(qk.botChats(), () => wrap(async () => (await client.bots.listChats()).chats));
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  const looksLikeBot = /^@/.test(query.trim()) || /bot$/i.test(needle);
  const [found, setFound] = React.useState<PublicBot[]>([]);

  React.useEffect(() => {
    if (!looksLikeBot || !/^[a-z0-9_]{1,32}$/.test(needle)) return setFound([]);
    let cancelled = false;
    const timer = setTimeout(() => {
      void wrap(() => client.bots.search(needle)).then((r) => {
        if (!cancelled) setFound(r.ok ? r.data.bots : []);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, looksLikeBot, needle]);

  const talking = new Set((chats.data ?? []).map((c) => c.bot.username.toLowerCase()));
  const others = found.filter((bot) => !talking.has(bot.username.toLowerCase()));
  if (others.length === 0) return null;

  return (
    <div data-testid="bot-chats" className="px-1.5 pt-1">
      <p className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("botChatList.bots")}</p>
      <ul>
        {others.map((bot) => (
          <BotSearchRow key={bot.id} bot={bot} />
        ))}
      </ul>
    </div>
  );
}
