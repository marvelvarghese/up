"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ChevronDown, Copy, LockKeyhole, RotateCw, SendHorizontal, ShieldAlert, Smile, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import type { ConversationRecord, StoredMessage } from "@/lib/up/message-store";
import { hueFor, personName, type Person } from "@/lib/up/people";
import { chatPanelPath } from "@/lib/up/routes";
import { bubbleTime, layoutThread, type ThreadItem } from "@/lib/up/thread-layout";
import { GroupAvatar, PersonAvatar } from "./avatar";
import { useContact, useConversations, useMessenger, useThread } from "./messenger-provider";
import { Ticks } from "./ticks";
import { UpMark } from "./up-mark";
import { usePeople, useWorkspace } from "./workspace-context";

/**
 * The right pane with nothing open (design §3.1): the lock mark and one line
 * about encryption.
 */
export function EmptyDetail() {
  return (
    <div className="grid h-full place-items-center px-8 text-center" data-testid="empty-detail">
      <div className="max-w-sm">
        <span className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-full bg-up-accent-soft text-up-accent">
          <LockKeyhole className="h-7 w-7" aria-hidden />
        </span>
        <p className="text-sm text-muted-foreground" data-testid="encryption-line">
          Messages are end-to-end encrypted. Only the people in a chat can read them.
        </p>
      </div>
    </div>
  );
}

/** The header every detail pane shares: a back arrow on phones, then its content. */
export function DetailHeader({ backHref, children, alwaysBack = false }: { backHref: string; children: React.ReactNode; alwaysBack?: boolean }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-up-pane px-2 wide:px-4">
      <Link
        href={backHref}
        aria-label="Back"
        data-testid="back"
        className={cn(
          "grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          !alwaysBack && "wide:hidden",
        )}
      >
        <ArrowLeft className="h-5 w-5" />
      </Link>
      {children}
    </header>
  );
}

/** Who a chat address names: a person (direct chat, `usr_…`) or a conversation (`cnv_…`, direct or group). */
export function useChatTarget(chatId: string): {
  loading: boolean;
  person: Person | null;
  conversation: ConversationRecord | null;
} {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const conversations = useConversations();
  const conversation =
    conversations?.find((candidate) =>
      chatId.startsWith("cnv_") ? candidate.id === chatId : candidate.kind === "direct" && candidate.peerUserId === chatId,
    ) ?? null;
  const isGroup = conversation?.kind === "group";
  const userId = isGroup ? null : chatId.startsWith("cnv_") ? (conversation?.peerUserId ?? null) : chatId;
  const person = (userId ? people.data?.people.find((candidate) => candidate.userId === userId) : undefined) ?? null;
  const loading = people.loading || (chatId.startsWith("cnv_") && conversations === null);
  return { loading, person, conversation };
}

/**
 * A conversation (design §3.3): the header, the encryption notice, the
 * messages with date chips, bubbles and ticks, and the composer.
 */
export function ConversationPane({ chatId, backHref }: { chatId: string; backHref: string }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const { messenger, connection } = useMessenger();
  const { loading, person, conversation } = useChatTarget(chatId);
  const [openError, setOpenError] = React.useState<string | null>(null);
  const contact = useContact(person?.userId ?? null);
  const isGroup = conversation?.kind === "group";

  const everyone = people.data?.people ?? [];
  const byId = React.useMemo(() => new Map(everyone.map((candidate) => [candidate.userId, candidate])), [everyone]);
  const personFor = React.useCallback(
    (userId: string): Person =>
      byId.get(userId) ?? { userId, displayName: null, email: null, role: "viewer", joinedAt: "" },
    [byId],
  );

  // Opening a chat with someone opens (or creates) the direct conversation; the server's call is idempotent.
  const peerId = person?.userId ?? null;
  const known = conversation !== null;
  React.useEffect(() => {
    if (!messenger || !peerId || known) return;
    let cancelled = false;
    setOpenError(null);
    messenger.openDirect(peerId).catch((error: unknown) => {
      if (!cancelled) setOpenError(error instanceof Error ? error.message : "The chat could not be opened.");
    });
    return () => {
      cancelled = true;
    };
  }, [messenger, peerId, known]);

  // What is open and visible arrives read.
  const conversationId = conversation?.id ?? null;
  React.useEffect(() => {
    if (!messenger || !conversationId) return;
    const update = () => messenger.setViewing(document.visibilityState === "visible" ? conversationId : null);
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      messenger.setViewing(null);
    };
  }, [messenger, conversationId]);

  if (loading) {
    return (
      <>
        <DetailHeader backHref={backHref}>
          <Skeleton className="h-9 w-9 rounded-full" />
          <Skeleton className="h-4 w-36" />
        </DetailHeader>
        <div className="flex-1 bg-up-thread" />
      </>
    );
  }

  if (!person && !isGroup) {
    return (
      <>
        <DetailHeader backHref={backHref}>
          <h2 className="text-sm font-semibold">Chat</h2>
        </DetailHeader>
        <div className="grid flex-1 place-items-center bg-up-thread px-8 text-center" data-testid="chat-missing">
          <p className="max-w-xs text-sm text-muted-foreground">
            There is no one here by that address. They may have left the workspace.
          </p>
        </div>
      </>
    );
  }

  const infoHref = chatPanelPath(org.slug, chatId, "info");
  const safetyHref = isGroup ? infoHref : chatPanelPath(org.slug, chatId, "safety");
  const waiting = !isGroup && (contact?.change?.wasVerified ?? false);
  const leftGroup = Boolean(conversation?.left);

  return (
    <>
      {isGroup && conversation ? (
        <GroupConversationHeader conversation={conversation} backHref={backHref} infoHref={infoHref} connection={connection} />
      ) : person ? (
        <ConversationHeader person={person} backHref={backHref} infoHref={infoHref} connection={connection} />
      ) : null}
      {waiting && person && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-xs" role="alert" data-testid="verified-changed-banner">
          <ShieldAlert className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <span className="flex-1">
            You had verified {personName(person)}, and their security code has changed. Messages to them wait until you review it.
          </span>
          <Link href={infoHref} className="font-medium text-up-accent hover:underline">
            Review
          </Link>
        </div>
      )}
      {conversation ? (
        <ThreadView
          conversation={conversation}
          person={person}
          personFor={personFor}
          safetyHref={safetyHref}
        />
      ) : (
        <Thread>
          <EncryptionNotice href={safetyHref} />
          {openError && (
            <p className="mt-6 text-center text-xs text-destructive" data-testid="chat-open-error">
              {openError}
            </p>
          )}
        </Thread>
      )}
      <Composer
        {...(leftGroup
          ? { disabledReason: "You are no longer a member of this group" }
          : messenger && conversation
            ? { onSend: (text: string) => void messenger.sendText(conversation.id, text).catch(() => undefined) }
            : { disabledReason: openError ? "This chat could not be opened" : "Opening the chat…" })}
      />
    </>
  );
}

function GroupConversationHeader({
  conversation,
  backHref,
  infoHref,
  connection,
}: {
  conversation: ConversationRecord;
  backHref: string;
  infoHref: string;
  connection?: string;
}) {
  const subtitle =
    connection === "connecting" || connection === "offline"
      ? "Connecting…"
      : connection === "replaced"
        ? "Open in another window"
        : conversation.left
          ? "You left this group"
          : `${conversation.memberIds.length} ${conversation.memberIds.length === 1 ? "member" : "members"}`;
  return (
    <DetailHeader backHref={backHref}>
      <Link
        href={infoHref}
        data-testid="conversation-header"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <GroupAvatar conversationId={conversation.id} photo={conversation.groupPhoto} size="sm" className="h-9 w-9" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold leading-5" data-testid="conversation-name">
            {conversation.groupName || "Group"}
          </h2>
          <p className="truncate text-xs leading-4 text-muted-foreground" data-testid="group-subtitle">
            {subtitle}
          </p>
        </div>
      </Link>
    </DetailHeader>
  );
}

export function ConversationHeader({
  person,
  backHref,
  infoHref,
  connection,
}: {
  person: Person;
  backHref: string;
  infoHref?: string;
  connection?: string;
}) {
  const status =
    connection === "connecting" || connection === "offline"
      ? "Connecting…"
      : connection === "replaced"
        ? "Open in another window"
        : null;
  const body = (
    <>
      <PersonAvatar person={person} size="sm" className="h-9 w-9" />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold leading-5" data-testid="conversation-name">
          {personName(person)}
        </h2>
        {/* No presence (design §3.5): the second line only says when this browser is not connected. */}
        {status && (
          <p className="truncate text-xs leading-4 text-muted-foreground" data-testid="connection-status">
            {status}
          </p>
        )}
      </div>
    </>
  );
  return (
    <DetailHeader backHref={backHref}>
      {infoHref ? (
        <Link
          href={infoHref}
          data-testid="conversation-header"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </Link>
      ) : (
        body
      )}
    </DetailHeader>
  );
}

function EncryptionNotice({ href }: { href: string }) {
  return (
    <div className="flex justify-center">
      <Link
        href={href}
        className="inline-flex max-w-md items-center gap-1.5 rounded-lg bg-up-accent-soft px-3 py-1.5 text-center text-[11px] leading-4 text-up-bubble-own-foreground outline-none hover:brightness-[0.98] focus-visible:ring-2 focus-visible:ring-ring dark:text-foreground"
        data-testid="encryption-notice"
      >
        <LockKeyhole className="h-3.5 w-3.5 shrink-0" aria-hidden />
        Messages are end-to-end encrypted. Only people in this chat can read them.
      </Link>
    </div>
  );
}

/** The scrollable thread. */
export const Thread = React.forwardRef<HTMLDivElement, { children: React.ReactNode; onScroll?: () => void }>(
  ({ children, onScroll }, ref) => (
    <div
      ref={ref}
      onScroll={onScroll}
      className="scrollbar-thin up-pattern min-h-0 flex-1 overflow-y-auto px-3 py-4 wide:px-[6%]"
      data-testid="thread"
    >
      {children}
    </div>
  ),
);
Thread.displayName = "Thread";

/** A small centred notice inside a thread: a date chip, a security-code change. */
export function ThreadNotice({
  children,
  icon,
  testid,
  tone = "neutral",
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  testid?: string;
  tone?: "neutral" | "accent";
}) {
  return (
    <div className="flex justify-center py-1.5">
      <p
        className={cn(
          "inline-flex max-w-md items-center gap-1.5 rounded-lg px-3 py-1 text-center text-[11px] font-medium leading-4 shadow-sm",
          tone === "accent" ? "bg-up-accent-soft text-up-bubble-own-foreground dark:text-foreground" : "bg-up-pane text-muted-foreground",
        )}
        data-testid={testid}
      >
        {icon}
        {children}
      </p>
    </div>
  );
}

const NEAR_BOTTOM_PX = 120;

function ThreadView({
  conversation,
  person,
  personFor,
  safetyHref,
}: {
  conversation: ConversationRecord;
  person: Person | null;
  personFor: (userId: string) => Person;
  safetyHref: string;
}) {
  const { messenger } = useMessenger();
  const thread = useThread(conversation.id);
  const isGroup = conversation.kind === "group";
  const ref = React.useRef<HTMLDivElement>(null);
  const atBottom = React.useRef(true);
  const [unseen, setUnseen] = React.useState(0);
  const lastId = React.useRef<string | null>(null);
  const restore = React.useRef<number | null>(null);
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const items = React.useMemo(() => layoutThread(thread.messages, now), [thread.messages, now]);

  // New messages: follow them if the member is at the bottom (or sent one), else count them in the pill.
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (restore.current !== null) {
      // An older page was put above: keep what the member was looking at where it was.
      element.scrollTop = element.scrollHeight - restore.current;
      restore.current = null;
      return;
    }
    const last = thread.messages[thread.messages.length - 1];
    const previous = lastId.current;
    lastId.current = last?.id ?? null;
    if (!last || last.id === previous) return;
    if (previous === null || atBottom.current || last.mine) {
      element.scrollTop = element.scrollHeight;
      atBottom.current = true;
      setUnseen(0);
    } else {
      setUnseen((count) => count + 1);
    }
  }, [thread.messages]);

  const onScroll = () => {
    const element = ref.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) setUnseen(0);
    if (element.scrollTop < 200 && thread.hasMore && restore.current === null) {
      restore.current = element.scrollHeight - element.scrollTop;
      void thread.loadOlder();
    }
  };

  const toBottom = () => {
    const element = ref.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    setUnseen(0);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Thread ref={ref} onScroll={onScroll}>
        {!thread.hasMore && !thread.loading && (
          <div className="pb-2">
            <EncryptionNotice href={safetyHref} />
          </div>
        )}
        <ol
          className="flex flex-col"
          data-testid="messages"
          aria-label={isGroup ? `Messages in ${conversation.groupName || "Group"}` : `Messages with ${person ? personName(person) : "chat"}`}
        >
          {items.map((item) => (
            <ThreadRow
              key={item.key}
              item={item}
              isGroup={isGroup}
              person={person}
              personFor={personFor}
              conversationId={conversation.id}
              onRetry={(id) => void messenger?.retry(id)}
            />
          ))}
        </ol>
      </Thread>
      {unseen > 0 && (
        <button
          type="button"
          onClick={toBottom}
          data-testid="new-messages-pill"
          className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-up-accent px-3 py-1.5 text-xs font-medium text-up-accent-foreground shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          {unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      )}
    </div>
  );
}

function ThreadRow({
  item,
  isGroup,
  person,
  personFor,
  conversationId,
  onRetry,
}: {
  item: ThreadItem;
  isGroup: boolean;
  person: Person | null;
  personFor: (userId: string) => Person;
  conversationId: string;
  onRetry: (id: string) => void;
}) {
  if (item.type === "date") {
    return (
      <li className="sticky top-0 z-10" data-testid="date-chip">
        <ThreadNotice>{item.label}</ThreadNotice>
      </li>
    );
  }
  const { message } = item;
  if (message.kind === "identity_changed") {
    const subject = person ?? personFor(message.subjectUserId ?? message.senderUserId);
    return (
      <li data-testid="identity-notice">
        <ThreadNotice tone="accent" icon={<ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />}>
          {personName(subject)}&apos;s security code changed
        </ThreadNotice>
      </li>
    );
  }
  if (message.kind === "group_event") {
    return (
      <li data-testid="group-notice">
        <ThreadNotice>{message.body ?? "Group updated"}</ThreadNotice>
      </li>
    );
  }
  const sender = isGroup && !message.mine ? personFor(message.senderUserId) : null;
  return (
    <li className={cn("flex items-end gap-1.5", message.mine ? "justify-end pr-2" : "justify-start pl-2", item.firstOfRun ? "mt-2" : "mt-0.5")}>
      {sender && (
        <span className="w-7 shrink-0" data-testid={item.lastOfRun ? "bubble-avatar" : undefined}>
          {item.lastOfRun && <PersonAvatar person={sender} size="sm" className="h-7 w-7 text-[10px]" />}
        </span>
      )}
      <Bubble
        message={message}
        tail={item.firstOfRun}
        senderLabel={sender && item.firstOfRun ? { name: personName(sender), hue: hueFor(sender.userId) } : null}
        conversationId={conversationId}
        onRetry={onRetry}
      />
    </li>
  );
}

function Bubble({
  message,
  tail,
  senderLabel,
  conversationId,
  onRetry,
}: {
  message: StoredMessage;
  tail: boolean;
  senderLabel?: { name: string; hue: number } | null;
  conversationId: string;
  onRetry: (id: string) => void;
}) {
  const { messenger } = useMessenger();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const press = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const undecryptable = message.kind === "undecryptable";
  const time = bubbleTime(message.sentAt);

  const startPress = (event: React.PointerEvent) => {
    if (event.pointerType !== "touch") return;
    press.current = setTimeout(() => setMenuOpen(true), 500);
  };
  const endPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };

  return (
    <div
      className={cn(
        "group relative max-w-[min(80%,34rem)] rounded-lg px-2.5 pb-1.5 pt-1.5 text-[14.5px] leading-[1.35] shadow-[0_1px_0.5px_rgba(0,0,0,0.08)]",
        message.mine ? "bg-up-bubble-own text-up-bubble-own-foreground" : "bg-up-bubble-other text-foreground",
        tail && (message.mine ? "rounded-tr-none" : "rounded-tl-none"),
      )}
      data-testid="bubble"
      data-mine={message.mine ? "true" : "false"}
      data-message-id={message.id}
      data-kind={message.kind}
      onPointerDown={startPress}
      onPointerUp={endPress}
      onPointerLeave={endPress}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      {tail && <Tail mine={message.mine} />}
      {senderLabel && (
        <p
          className="mb-0.5 truncate text-xs font-semibold leading-4"
          style={{ color: `hsl(${senderLabel.hue} 55% 44%)` }}
          data-testid="bubble-sender"
        >
          {senderLabel.name}
        </p>
      )}
      {undecryptable ? (
        <p className="italic text-muted-foreground" data-testid="bubble-text">
          <LockKeyhole className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
          Couldn&apos;t decrypt this message
          <MetaSpacer time={time} mine={false} />
        </p>
      ) : (
        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]" data-testid="bubble-text">
          {message.body}
          <MetaSpacer time={time} mine={message.mine} />
        </p>
      )}
      <span className="absolute bottom-1 right-2 flex items-center gap-0.5 text-[11px] leading-none text-muted-foreground">
        <time dateTime={message.sentAt} data-testid="bubble-time">
          {time}
        </time>
        {message.mine &&
          message.status &&
          (message.status === "failed" ? (
            <button type="button" onClick={() => onRetry(message.id)} aria-label="Not sent. Try again" data-testid="retry" className="text-destructive">
              <Ticks status="failed" />
            </button>
          ) : (
            <Ticks status={message.status} />
          ))}
      </span>

      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Message menu"
            data-testid="bubble-menu"
            className={cn(
              "absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full text-muted-foreground opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100",
              message.mine ? "bg-up-bubble-own" : "bg-up-bubble-other",
            )}
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={message.mine ? "end" : "start"} className="min-w-[160px]">
          {!undecryptable && (
            <DropdownMenuItem data-testid="menu-copy" onSelect={() => void navigator.clipboard?.writeText(message.body ?? "").catch(() => undefined)}>
              <Copy className="h-4 w-4 opacity-70" /> Copy
            </DropdownMenuItem>
          )}
          {message.mine && message.status === "failed" && (
            <DropdownMenuItem onSelect={() => onRetry(message.id)}>
              <RotateCw className="h-4 w-4 opacity-70" /> Try again
            </DropdownMenuItem>
          )}
          <DropdownMenuItem data-testid="menu-delete" onSelect={() => void messenger?.deleteForMe(conversationId, message.id)}>
            <Trash2 className="h-4 w-4 opacity-70" /> Delete for me
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * Room on the last line for the time and ticks, which sit absolutely at the
 * bottom right: an invisible copy of them, so the room is exactly their width
 * in any locale's time format.
 */
function MetaSpacer({ time, mine }: { time: string; mine: boolean }) {
  return (
    <span aria-hidden className="invisible ml-2 inline-flex items-center gap-0.5 align-bottom text-[11px] leading-none">
      {time}
      {mine && <span className="inline-block h-4 w-4" />}
    </span>
  );
}

/** The small tail on the first bubble of a run, at its top outer corner. */
function Tail({ mine }: { mine: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 8 13"
      className={cn("absolute top-0 h-[13px] w-2", mine ? "-right-2 text-up-bubble-own" : "-left-2 -scale-x-100 text-up-bubble-other")}
    >
      <path d="M0 0h8L1.5 9.5C1 10.3 0 10 0 9V0z" fill="currentColor" />
    </svg>
  );
}

const EMOJI = [
  "😀", "😂", "🥲", "😊", "😍", "😘", "😎", "🤔", "😅", "😢", "😭", "😡",
  "👍", "👎", "👏", "🙏", "💪", "👋", "🤝", "🙌", "❤️", "🔥", "🎉", "✅",
  "😴", "🤯", "🥳", "😬", "🙈", "👀", "💯", "✨", "☕", "🍕", "⚽", "🚗",
];

/**
 * The composer row (design §3.3): emoji, a text field that grows to five
 * lines, and a round send button that appears when there is text. Enter sends
 * on wide screens; Shift+Enter is a new line. Attach arrives with UP5.
 */
export function Composer({
  onSend,
  disabledReason,
}: {
  onSend?: (text: string) => void;
  disabledReason?: string;
}) {
  const [text, setText] = React.useState("");
  const [picker, setPicker] = React.useState(false);
  const pickerRef = React.useRef<HTMLDivElement>(null);
  const emojiButton = React.useRef<HTMLButtonElement>(null);
  const caret = React.useRef<number | null>(null);
  const disabled = !onSend;

  // The picker closes on a press anywhere else (and on send), without a backdrop that eats the press.
  React.useEffect(() => {
    if (!picker) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (pickerRef.current?.contains(target) || emojiButton.current?.contains(target))) return;
      setPicker(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [picker]);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const hasText = text.trim() !== "";

  const send = () => {
    const value = text.trim();
    if (!value || !onSend) return;
    onSend(value);
    setText("");
    setPicker(false);
    ref.current?.focus();
  };

  const insert = (emoji: string) => {
    const field = ref.current;
    if (!field) return setText((value) => value + emoji);
    const start = field.selectionStart ?? text.length;
    const end = field.selectionEnd ?? text.length;
    caret.current = start + emoji.length;
    setText(text.slice(0, start) + emoji + text.slice(end));
  };

  // Put the caret after an inserted emoji in the same commit as the text, before any next keystroke.
  React.useLayoutEffect(() => {
    const field = ref.current;
    if (caret.current === null || !field) return;
    field.focus();
    field.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  React.useEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 5 * 20 + 20)}px`;
  }, [text]);

  return (
    <footer
      className="relative flex shrink-0 items-end gap-2 border-t bg-up-pane px-2 py-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] wide:px-4"
      data-testid="composer"
    >
      {picker && (
        <>
          <div
            ref={pickerRef}
            className="absolute bottom-full left-2 z-20 mb-2 grid w-[18rem] grid-cols-8 gap-0.5 rounded-xl border bg-popover p-2 shadow-xl"
            role="dialog"
            aria-label="Emoji"
            data-testid="emoji-picker"
            onKeyDown={(event) => {
              if (event.key === "Escape") setPicker(false);
            }}
          >
            {EMOJI.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="grid h-8 w-8 place-items-center rounded-md text-xl outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => insert(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        </>
      )}
      <button
        ref={emojiButton}
        type="button"
        aria-label="Emoji"
        aria-expanded={picker}
        disabled={disabled}
        data-testid="emoji-button"
        onClick={() => setPicker((open) => !open)}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <Smile className="h-5 w-5" />
      </button>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends on wide screens; a phone's Enter makes a new line.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(min-width: 641px)").matches) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={disabled ? (disabledReason ?? "Message") : "Message"}
        aria-label="Message"
        data-testid="composer-input"
        className="max-h-[120px] min-h-10 flex-1 resize-none rounded-[1.25rem] border border-transparent bg-up-row px-3.5 py-2.5 text-[14.5px] leading-5 outline-none placeholder:text-muted-foreground focus-visible:border-up-accent disabled:cursor-not-allowed disabled:opacity-70"
      />
      {hasText && !disabled && (
        <button
          type="button"
          aria-label="Send"
          onClick={send}
          data-testid="composer-send"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <SendHorizontal className="h-5 w-5" />
        </button>
      )}
    </footer>
  );
}

/** Shown while the workspace itself is still loading. */
export function Splash({ text }: { text?: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-up-thread" role="status">
      <div className="flex flex-col items-center gap-3">
        <UpMark className="h-12 w-12" />
        {text && <p className="text-sm text-muted-foreground">{text}</p>}
      </div>
    </div>
  );
}
