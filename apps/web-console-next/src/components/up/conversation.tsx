"use client";

import { disappearingNotice, quoteText } from "@/lib/up/last-words";
import { nameList } from "@/lib/up/groups/strings";
import { rightToLeft, t } from "@/lib/i18n";
import { textDirection } from "@/lib/i18n/direction";
import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Ban, ChevronDown, Copy, Laptop, LockKeyhole, Plus, Radio, Reply, RotateCw, SendHorizontal, ShieldAlert, Smile, Timer, Trash2, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { tapFeedback } from "@/lib/up/native-shell";
import { cn } from "@/lib/cn";
import { messageSortKey, previewOf, type ConversationRecord, type StoredMessage } from "@/lib/up/message-store";
import { captureProblem } from "@/lib/up/media/capture-errors";
import { senderNameColors } from "@/lib/up/a11y/contrast";
import { hueFor, personName, type Person } from "@/lib/up/people";
import { upPlatform } from "@/lib/up/platform";
import { chatPanelPath } from "@/lib/up/routes";
import { bubbleTime, layoutThread } from "@/lib/up/thread-layout";
import { MAX_REPLY_EXCERPT_LENGTH, MAX_TEXT_LENGTH, type ReplyQuote } from "@/lib/up/wire";
import { Announcer, useAnnouncement } from "./a11y/announcer";
import { onThreadKeyDown } from "./a11y/thread-keys";
import { GroupAvatar, PersonAvatar } from "./avatar";
import { findMentions, type Mentionable } from "@/lib/up/actions/mentions";
import { mentionablesOf, useMentionPicker } from "./actions/mention-picker";
import { AttachMenu } from "./actions/attach-menu";
import { useMessageActions } from "./actions/message-actions";
import { CallButton } from "./calls/call-button";
import { useCall } from "./calls/call-provider";
import { CallNoticeIcon, callNoticeLabel } from "./calls/call-notice";
import { useOpenAtMessage } from "./actions/open-at";
import { SelectableRow, SelectionProvider } from "./actions/selection";
import { GroupDescriptionBanner } from "./groups/group-description";
import { GroupNoticeText } from "./groups/group-notice";
import { useDraft } from "./flow/use-draft";
import { useThreadWindow } from "./flow/use-thread-window";
import { ChatSearchBar, ChatSearchButton } from "./flow/chat-search";
import { COMPOSER_FIELD, useShortcut } from "./flow/shortcuts";
import { JumpToLatestButton, UnreadDivider } from "./flow/thread-extras";
import { useShownMessages } from "./flow/use-shown-messages";
import { AWAY_FROM_END_PX, UNREAD_LOOKBACK, firstUnread, keyBefore, receiptsOwed, unreadAfter } from "@/lib/up/flow/unread";
import { onJump, takeJump } from "@/lib/up/flow/jump";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import { useToast } from "@/components/ui/toast";
import { StatusReplyQuote } from "./groups/status-answer";
import { mayPost } from "@/lib/up/groups/settings";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { AttachmentView, ImageLightbox, useAttachmentCache, useForgetRemovedAttachments } from "./attachments";
import { attachmentLabel, cleanMime } from "@/lib/up/attachments";
import { albumCaptions, collapseAlbums, type AlbumThreadItem } from "@/lib/up/media/albums";
import type { AttachInput } from "@/lib/up/media/prepare";
import { pastedFiles } from "@/lib/up/media/incoming";
import type { LinkPreview } from "@/lib/up/media/links";
import { AlbumView } from "./media/album";
import { QUICK_REACTIONS } from "@/lib/up/media/emoji";
import { EmojiDialog, EmojiPicker } from "./media/emoji-picker";
import { LinkPreviewCard, LinkedText, useComposerLinkPreview } from "./media/link-preview";
import { useFileDrop } from "./media/drop-zone";
import { SendPreview } from "./media/send-preview";
import { VoiceBar, VoiceButton, useVoiceNote } from "./media/voice-recorder";
import { useContact, useConversations, useMessenger, useTyping } from "./messenger-provider";
import { Ticks } from "./ticks";
import { UpMark } from "./up-mark";
import { BlockedComposerBar, BlockedMessageGate } from "./safety/blocking";
import { usePeople, useWorkspace } from "./workspace-context";

/** A sender's name in its own colour, dark enough on the light bubble and light enough on the dark one (RC-4). */
function senderNameStyle(hue: number): React.CSSProperties {
  const colors = senderNameColors(hue);
  return { "--sender-light": colors.light, "--sender-dark": colors.dark } as React.CSSProperties;
}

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
          {t("conversation.messagesAreEndToEndEncrypted")}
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
        aria-label={t("common.back")}
        data-testid="back"
        className={cn(
          "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring wide:h-9 wide:w-9",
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
  const { org, user } = useWorkspace();
  const people = usePeople(org.id);
  const { messenger, connection } = useMessenger();
  const attachmentCache = useAttachmentCache();
  const { loading, person, conversation } = useChatTarget(chatId);
  const [openError, setOpenError] = React.useState<string | null>(null);
  const [replyTo, setReplyTo] = React.useState<ReplyQuote | null>(null);
  const contact = useContact(person?.userId ?? null);
  const isGroup = conversation?.kind === "group";
  const conversationId = conversation?.id ?? null;
  const typingIds = useTyping(conversationId);
  const draft = useDraft(messenger, conversation);
  const [searching, setSearching] = React.useState(false);
  useShortcut("searchInChat", () => (conversation ? setSearching(true) : false));
  React.useEffect(() => {
    setSearching(false);
  }, [conversationId]);

  React.useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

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
      if (!cancelled) setOpenError(error instanceof Error ? error.message : t("conversation.theChatCouldNotBeOpened"));
    });
    return () => {
      cancelled = true;
    };
  }, [messenger, peerId, known]);

  // What is open and visible arrives read.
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
          <h2 className="text-sm font-semibold">{t("common.chat")}</h2>
        </DetailHeader>
        <div className="grid flex-1 place-items-center bg-up-thread px-8 text-center" data-testid="chat-missing">
          <p className="max-w-xs text-sm text-muted-foreground">
            {t("conversation.thereIsNoOneHereBy")}
          </p>
        </div>
      </>
    );
  }

  const mentionable = mentionablesOf(conversation, messenger?.selfId ?? "", (userId) => personName(personFor(userId)));
  const infoHref = chatPanelPath(org.slug, chatId, "info");
  const safetyHref = isGroup ? infoHref : chatPanelPath(org.slug, chatId, "safety");
  // up-flow FL-4: search inside this chat.
  const searchButton = conversation ? <ChatSearchButton pressed={searching} onClick={() => setSearching((open) => !open)} /> : null;
  const waiting = !isGroup && (contact?.change?.wasVerified ?? false);
  const leftGroup = Boolean(conversation?.left);
  // up-safety SF-1: with someone the member blocked, a bar stands where the composer was.
  const blockedPerson = !isGroup && person && contact?.blocked ? person : null;
  const typingText =
    typingIds.length === 0
      ? null
      : !isGroup
        ? t("conversation.typing")
        : typingIds.length === 1
          ? t("conversation.isTyping", { name: personName(personFor(typingIds[0]!)) })
          : t("conversation.areTyping", { names: nameList(typingIds.slice(0, 2).map((id) => personName(personFor(id)))) });

  return (
    <>
      {/* RC-4: that someone is typing is said once, politely; in a direct chat with the person's name. */}
      <Announcer
        text={typingText === null ? "" : isGroup || !person ? typingText : t("conversation.isTyping", { name: personName(person) })}
        testId="typing-announcer"
      />
      {isGroup && conversation ? (
        <GroupConversationHeader
          conversation={conversation}
          backHref={backHref}
          infoHref={infoHref}
          connection={connection}
          typingText={typingText}
          actions={searchButton}
        />
      ) : person ? (
        <ConversationHeader
          person={person}
          backHref={backHref}
          infoHref={infoHref}
          connection={connection}
          typingText={typingText}
          actions={
            <>
              {searchButton}
              <CallButton conversation={conversation} name={personName(person)} />
            </>
          }
        />
      ) : null}
      {isGroup && conversation && <GroupDescriptionBanner conversation={conversation} />}
      {searching && conversation && <ChatSearchBar conversationId={conversation.id} onClose={() => setSearching(false)} />}
      {waiting && person && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-xs" role="alert" data-testid="verified-changed-banner">
          <ShieldAlert className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <span className="flex-1">
            {t("conversation.youHadVerifiedAndTheirSecurity", { name: personName(person) })}
          </span>
          <Link href={infoHref} className="font-medium text-up-accent hover:underline">
            {t("conversation.review")}
          </Link>
        </div>
      )}
      {conversation ? (
        <ThreadView
          conversation={conversation}
          person={person}
          personFor={personFor}
          safetyHref={safetyHref}
          onReply={(message) =>
            setReplyTo({
              messageId: message.id,
              senderUserId: message.senderUserId,
              excerpt: (message.body ?? "").slice(0, MAX_REPLY_EXCERPT_LENGTH),
            })
          }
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
      {blockedPerson ? <BlockedComposerBar person={blockedPerson} /> : (
      <Composer
        key={draft.key}
        initialText={draft.initialText}
        onTextChange={draft.onTextChange}
        mentionable={mentionable}
        conversationId={!leftGroup && messenger && conversation ? conversation.id : undefined}
        replyTo={replyTo ? { quote: replyTo, senderName: personName(personFor(replyTo.senderUserId)) } : null}
        onCancelReply={() => setReplyTo(null)}
        {...(leftGroup
          ? { disabledReason: t("conversation.youAreNoLongerAMember") }
          : conversation && !mayPost(conversation, user.id)
            ? { disabledReason: GROUP_STRINGS.settings.composerClosed }
          : messenger && conversation
            ? {
                linkPreviews: true,
                onSend: (text: string, preview?: LinkPreview) => {
                  const quote = replyTo;
                  setReplyTo(null);
                  void messenger.sendTyping(conversation.id, "stopped");
                  const extras = findMentions(text, mentionable ?? []);
                  // The composer shows what went wrong and gives the text back (HD-10).
                  return messenger
                    .sendText(conversation.id, text, { ...(quote ? { replyTo: quote } : {}), ...(preview ? { preview } : {}), extras })
                    .then(() => undefined);
                },
                onAttach: async (file: AttachInput, caption?: string) => {
                  const quote = replyTo;
                  setReplyTo(null);
                  const { attachment } = await messenger.sendAttachment(
                    conversation.id,
                    file,
                    { ...(caption ? { caption } : {}), ...(quote ? { replyTo: quote } : {}) },
                  );
                  // The sender's own copy shows from what it already has, without a download.
                  attachmentCache?.seed(attachment.digest, new Blob([file.bytes as BlobPart], { type: attachment.mime }));
                },
                onTyping: (action: "started" | "stopped") => {
                  void messenger.sendTyping(conversation.id, action);
                },
              }
            : { disabledReason: openError ? t("conversation.thisChatCouldNotBeOpened") : t("conversation.openingTheChat") })}
      />
      )}
    </>
  );
}

function GroupConversationHeader({
  conversation,
  backHref,
  infoHref,
  connection,
  typingText,
  actions,
}: {
  conversation: ConversationRecord;
  backHref: string;
  infoHref: string;
  connection?: string;
  typingText?: string | null;
  /** Buttons at the header's end (up-flow FL-4: search in this chat). */
  actions?: React.ReactNode;
}) {
  const subtitle =
    connection === "connecting" || connection === "offline"
      ? "Connecting…"
      : connection === "replaced"
        ? t("conversation.openInAnotherWindow")
        : typingText
          ? typingText
          : conversation.left
            ? t("conversation.youLeftThisGroup")
            : `${conversation.memberIds.length} ${conversation.memberIds.length === 1 ? "member" : "members"}`;
  return (
    <DetailHeader backHref={backHref}>
      <Link
        href={infoHref}
        data-testid="conversation-header"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1 pe-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <GroupAvatar conversationId={conversation.id} photo={conversation.groupPhoto} size="sm" className="h-9 w-9" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold leading-5" data-testid="conversation-name">
            {conversation.groupName || t("common.group")}
          </h2>
          <p
            className={cn("truncate text-xs leading-4", typingText ? "font-medium text-up-accent" : "text-muted-foreground")}
            data-testid={typingText ? "typing-indicator" : "group-subtitle"}
          >
            {subtitle}
          </p>
        </div>
      </Link>
      {actions}
    </DetailHeader>
  );
}

export function ConversationHeader({
  person,
  backHref,
  infoHref,
  connection,
  typingText,
  actions,
}: {
  person: Person;
  backHref: string;
  infoHref?: string;
  connection?: string;
  typingText?: string | null;
  /** Buttons at the header's end (up-flow FL-4: search in this chat; up-calls: the call button). */
  actions?: React.ReactNode;
}) {
  const status =
    connection === "connecting" || connection === "offline"
      ? "Connecting…"
      : connection === "replaced"
        ? t("conversation.openInAnotherWindow")
        : null;
  const body = (
    <>
      <PersonAvatar person={person} size="sm" className="h-9 w-9" />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold leading-5" data-testid="conversation-name">
          {personName(person)}
        </h2>
        {status ? (
          <p className="truncate text-xs leading-4 text-muted-foreground" data-testid="connection-status">
            {status}
          </p>
        ) : typingText ? (
          <p className="truncate text-xs font-medium leading-4 text-up-accent" data-testid="typing-indicator">
            {typingText}
          </p>
        ) : null}
      </div>
    </>
  );
  return (
    <DetailHeader backHref={backHref}>
      {infoHref ? (
        <Link
          href={infoHref}
          data-testid="conversation-header"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1 pe-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </Link>
      ) : (
        body
      )}
      {actions}
    </DetailHeader>
  );
}

function EncryptionNotice({ href }: { href: string }) {
  return (
    <div className="flex justify-center">
      <Link
        href={href}
        className="inline-flex max-w-md items-center gap-1.5 rounded-2xl bg-up-pane/80 px-3 py-1.5 text-center text-[12px] leading-4 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="encryption-notice"
      >
        <LockKeyhole className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t("conversation.messagesAreEndToEndEncrypted2")}
      </Link>
    </div>
  );
}

/** The scrollable thread. */
export const Thread = React.forwardRef<HTMLDivElement, { children: React.ReactNode; onScroll?: () => void }>(
  ({ children, onScroll }, ref) => (
    // RC-4: the thread takes focus, so it scrolls from the keyboard, and the arrow keys walk its messages.
    <div
      ref={ref}
      onScroll={onScroll}
      onKeyDown={onThreadKeyDown}
      tabIndex={0}
      role="region"
      aria-label={t("conversation.messagesUseTheUpAndDown")}
      className="scrollbar-thin up-pattern min-h-0 flex-1 overflow-y-auto px-3 py-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring wide:px-[6%]"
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
  onReply,
}: {
  conversation: ConversationRecord;
  person: Person | null;
  personFor: (userId: string) => Person;
  safetyHref: string;
  onReply: (message: StoredMessage) => void;
}) {
  const { messenger } = useMessenger();
  // up-flow FL-4: a window on the history that can be moved to any message.
  const thread = useThreadWindow(conversation.id);
  useForgetRemovedAttachments(thread.messages);
  const { toast } = useToast();
  /** The message to bring to the middle of the screen once it is rendered. */
  const pendingScroll = React.useRef<string | null>(null);
  const [scrollRequest, setScrollRequest] = React.useState(0);
  const isGroup = conversation.kind === "group";
  const ref = React.useRef<HTMLDivElement>(null);
  const atBottom = React.useRef(true);
  // up-flow FL-5: where the unread messages start, how many are still below, and what has been on screen.
  const [opened] = React.useState(() => ({ unread: conversation.unread }));
  const [dividerId, setDividerId] = React.useState<string | null>(null);
  const dividerSettled = React.useRef(opened.unread === 0);
  const openAtDivider = React.useRef(false);
  const [shownEpoch, setShownEpoch] = React.useState(0);
  const [away, setAway] = React.useState(false);
  const [seenThrough, setSeenThrough] = React.useState<string | null>(null);
  const seenStarted = React.useRef(false);
  const receiptsAsked = React.useRef(new Set<string>());
  const windowMessages = React.useRef(thread.messages);
  windowMessages.current = thread.messages;
  const [announcement, announce] = useAnnouncement();
  /** The message last read out. Its words do not stay in the page once it is deleted or changed, or after a few seconds. */
  const announced = React.useRef<{ id: string; body: string | undefined } | null>(null);
  React.useEffect(() => {
    const said = announced.current;
    if (!said) return;
    const now = thread.messages.find((message) => message.id === said.id);
    if (!now || now.body !== said.body) {
      announced.current = null;
      announce("");
    }
  }, [thread.messages, announce]);
  React.useEffect(() => {
    if (!announcement) return;
    const timer = setTimeout(() => {
      announced.current = null;
      announce("");
    }, 10_000);
    return () => clearTimeout(timer);
  }, [announcement, announce]);
  const [highlightedId, setHighlightedId] = React.useState<string | null>(null);
  const highlightTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastId = React.useRef<string | null>(null);
  /** Set when an older page was asked for: how far from the end the member was, and what was first then. */
  const restore = React.useRef<{ fromEnd: number; firstId: string | null } | null>(null);
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  React.useEffect(() => {
    return () => {
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    };
  }, []);

  const goTo = thread.goTo;
  const jumpToMessage = React.useCallback(
    (messageId: string) => {
      // Loaded or not: the window is extended or moved until the message is in it (FL-4).
      void goTo(messageId).then((found) => {
        if (!found) return toast({ kind: "default", title: FLOW_STRINGS.messageNotOnDevice });
        pendingScroll.current = messageId;
        setScrollRequest((count) => count + 1);
      });
    },
    [goTo, toast],
  );
  // A search result, or the search inside this chat, asks for a message.
  React.useEffect(() => {
    const asked = takeJump(conversation.id);
    if (asked) jumpToMessage(asked);
    return onJump((request) => {
      if (request.conversationId !== conversation.id) return;
      const messageId = takeJump(conversation.id);
      if (messageId) jumpToMessage(messageId);
    });
  }, [conversation.id, jumpToMessage]);

  // A starred message (up-actions AC-4) opens the chat at it through the same window: older pages until it is loaded.
  const pageable = React.useMemo(
    () => ({ messages: thread.messages, loading: thread.loading, hasMore: thread.hasOlder, loadOlder: thread.loadOlder }),
    [thread.messages, thread.loading, thread.hasOlder, thread.loadOlder],
  );
  useOpenAtMessage(conversation.id, pageable, jumpToMessage);

  const items = React.useMemo(() => collapseAlbums(layoutThread(thread.messages, now)), [thread.messages, now]);

  // FL-5: find the first unread message (reading further back if it is not in the first page) and open there.
  const loadOlderPage = thread.loadOlder;
  React.useEffect(() => {
    if (thread.loading) return;
    if (dividerSettled.current) {
      // Nothing unread on opening: everything loaded has been read.
      if (!seenStarted.current && thread.messages.length > 0) {
        seenStarted.current = true;
        setSeenThrough(messageSortKey(thread.messages[thread.messages.length - 1]!));
      }
      return;
    }
    const found = firstUnread(thread.messages, opened.unread);
    if (!found.complete && thread.hasOlder && thread.messages.length < UNREAD_LOOKBACK) {
      void loadOlderPage();
      return;
    }
    dividerSettled.current = true;
    seenStarted.current = true;
    if (!found.id) return;
    setDividerId(found.id);
    setSeenThrough(keyBefore(thread.messages, found.id));
    openAtDivider.current = true;
    setScrollRequest((count) => count + 1);
    // What is on screen once the thread is at the divider is reported from scratch.
    setShownEpoch((epoch) => epoch + 1);
  }, [thread.loading, thread.messages, thread.hasOlder, loadOlderPage, opened.unread]);

  // FL-5: a read receipt for every message that has been on screen, and how far the member has read.
  useShownMessages(
    ref,
    thread.messages,
    (ids) => {
      if (!dividerSettled.current) return;
      const shown = windowMessages.current.filter((message) => ids.includes(message.id));
      if (shown.length === 0) return;
      const newest = messageSortKey(shown[shown.length - 1]!);
      setSeenThrough((current) => (current === null || newest > current ? newest : current));
      const owed = receiptsOwed(shown, receiptsAsked.current);
      if (owed.length === 0 || !messenger) return;
      for (const id of owed) receiptsAsked.current.add(id);
      void messenger.markShown(conversation.id, owed);
    },
    shownEpoch,
  );
  const unreadBelowCount = unreadAfter(thread.messages, seenThrough) + thread.below;

  // New messages: follow them if the member is at the bottom (or sent one), else count them in the pill.
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const last = thread.messages[thread.messages.length - 1];
    const previous = lastId.current;
    lastId.current = last?.id ?? null;
    // A place the thread was asked to go to comes before everything else, and settles the rest.
    if (openAtDivider.current) {
      const divider = element.querySelector('[data-testid="unread-divider"]');
      if (divider) {
        // The chat opens with the divider just under the top, the unread messages below it.
        element.scrollTop += divider.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
        openAtDivider.current = false;
        restore.current = null;
        const fromEnd = element.scrollHeight - element.scrollTop - element.clientHeight;
        atBottom.current = fromEnd < NEAR_BOTTOM_PX;
        setAway(fromEnd > AWAY_FROM_END_PX);
        return;
      }
    }
    if (pendingScroll.current) {
      const target = element.querySelector(`[data-message-id="${pendingScroll.current}"]`) as HTMLElement | null;
      if (target) {
        // Scroll the thread itself, not `scrollIntoView`: that also moves any clipped ancestor it can.
        const box = target.getBoundingClientRect();
        element.scrollTop += box.top - element.getBoundingClientRect().top - (element.clientHeight - box.height) / 2;
        setHighlightedId(pendingScroll.current);
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightedId(null), 2000);
        pendingScroll.current = null;
        restore.current = null;
        atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
        return;
      }
    }
    if (restore.current !== null) {
      const asked = restore.current;
      restore.current = null;
      // An older page was put above: keep what the member was looking at where it was. If nothing
      // was added above (there was nothing older after all), this change is something else.
      if ((thread.messages[0]?.id ?? null) !== asked.firstId) {
        element.scrollTop = element.scrollHeight - asked.fromEnd;
        return;
      }
    }
    // A window that was moved back grows at its end as it is read, not because a message arrived.
    if (thread.hasNewer) return;
    if (!last || last.id === previous) return;
    // RC-4: someone else's new message is read out, wherever the thread is scrolled to.
    if (previous !== null && !last.mine && (last.kind === "text" || last.kind === "undecryptable")) {
      announced.current = { id: last.id, body: last.body };
      announce(`${personName(personFor(last.senderUserId))}: ${previewOf(last, (id) => personName(personFor(id)))}`);
    }
    if (previous === null || atBottom.current || last.mine) {
      element.scrollTop = element.scrollHeight;
      atBottom.current = true;
      setAway(false);
    }
  }, [thread.messages, thread.hasNewer, scrollRequest]);

  const onScroll = () => {
    const element = ref.current;
    if (!element) return;
    const fromEnd = element.scrollHeight - element.scrollTop - element.clientHeight;
    const nearEnd = fromEnd < NEAR_BOTTOM_PX;
    atBottom.current = nearEnd && !thread.hasNewer;
    setAway(fromEnd > AWAY_FROM_END_PX);
    if (element.scrollTop < 200 && thread.hasOlder && restore.current === null) {
      restore.current = { fromEnd: element.scrollHeight - element.scrollTop, firstId: thread.messages[0]?.id ?? null };
      void thread.loadOlder();
    }
    // Reading on from a window that was moved back: the next page joins at the end.
    if (nearEnd && thread.hasNewer) void thread.loadNewer();
  };

  const toBottom = () => {
    const element = ref.current;
    if (!element) return;
    if (thread.hasNewer) {
      // Back to the newest page; the effect above follows it to the end.
      atBottom.current = true;
      void thread.toLatest();
      return;
    }
    // Straight there: a smooth scroll would put everything in between on screen for a moment, and
    // what is on screen is acknowledged as read (FL-5).
    element.scrollTop = element.scrollHeight;
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SelectionProvider conversationId={conversation.id} messages={thread.messages} nameOf={(userId) => personName(personFor(userId))}>
      <Thread ref={ref} onScroll={onScroll}>
        {!thread.hasOlder && !thread.loading && (
          <div className="pb-2">
            <EncryptionNotice href={safetyHref} />
          </div>
        )}
        <Announcer text={announcement} testId="message-announcer" />
        <ol
          className="flex flex-col"
          data-testid="messages"
          aria-label={isGroup ? t("conversation.messagesIn", { name: conversation.groupName || t("common.group") }) : person ? t("conversation.messagesWith", { name: personName(person) }) : t("conversation.messagesWithChat")}
        >
          {items.map((item) => (
            <React.Fragment key={item.key}>
              {item.type === "message" && dividerId !== null && (item.message.id === dividerId || Boolean(item.album?.some((photo) => photo.id === dividerId))) && <UnreadDivider />}
              <ThreadRow
              item={item}
              isGroup={isGroup}
              person={person}
              personFor={personFor}
              conversationId={conversation.id}
              highlightedId={highlightedId}
              onRetry={(id) => void messenger?.retry(id)}
              onReply={onReply}
              onReact={(id, emoji) => void messenger?.sendReaction(conversation.id, id, emoji)}
              onJumpToMessage={jumpToMessage}
            />
            </React.Fragment>
          ))}
        </ol>
      </Thread>
      {(away || thread.hasNewer) && <JumpToLatestButton count={unreadBelowCount} onClick={toBottom} />}
      </SelectionProvider>
    </div>
  );
}

function ThreadRow({
  item,
  isGroup,
  person,
  personFor,
  conversationId,
  highlightedId,
  onRetry,
  onReply,
  onReact,
  onJumpToMessage,
}: {
  item: AlbumThreadItem;
  isGroup: boolean;
  person: Person | null;
  personFor: (userId: string) => Person;
  conversationId: string;
  highlightedId: string | null;
  onRetry: (id: string) => void;
  onReply: (message: StoredMessage) => void;
  onReact: (id: string, emoji: string) => void;
  onJumpToMessage: (messageId: string) => void;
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
          {t("conversation.sSecurityCodeChanged", { name: personName(subject) })}
        </ThreadNotice>
      </li>
    );
  }
  if (message.kind === "device_added") {
    // up-safety SF-5: worded here, from whose device it is.
    const subject = person ?? personFor(message.subjectUserId ?? message.senderUserId);
    return (
      <li data-testid="device-notice">
        <ThreadNotice tone="accent" icon={<Laptop className="h-3.5 w-3.5 shrink-0" aria-hidden />}>
          {t("conversation.linkedANewDevice", { name: personName(subject) })}
        </ThreadNotice>
      </li>
    );
  }
  if (message.kind === "group_event") {
    return (
      <li data-testid="group-notice">
        <ThreadNotice>
          <GroupNoticeText message={message} nameOf={(userId) => personName(personFor(userId))} />
        </ThreadNotice>
      </li>
    );
  }
  if (message.kind === "call" && message.call) {
    return (
      <li data-testid="call-notice" data-outcome={message.call.outcome} data-direction={message.call.direction}>
        <ThreadNotice icon={<CallNoticeIcon notice={message.call} className="h-3.5 w-3.5 shrink-0" />}>{callNoticeLabel(message.call)}</ThreadNotice>
      </li>
    );
  }
  if (message.kind === "disappearing_event") {
    return (
      <li data-testid="disappearing-notice">
        <ThreadNotice icon={<Timer className="h-3.5 w-3.5 shrink-0" aria-hidden />}>
          {disappearingNotice(message, (id) => personName(personFor(id)))}
        </ThreadNotice>
      </li>
    );
  }
  const sender = isGroup && !message.mine ? personFor(message.senderUserId) : null;
  const quoteSender = message.replyTo ? personName(personFor(message.replyTo.senderUserId)) : null;
  return (
    <BlockedMessageGate senderUserId={isGroup && !message.mine ? message.senderUserId : null}>
    <SelectableRow message={message} className={cn("flex items-end gap-1.5", message.mine ? "justify-end pe-2" : "justify-start ps-2", item.firstOfRun ? "mt-2" : "mt-0.5")}>
      {sender && (
        <span className="w-7 shrink-0" data-testid={item.lastOfRun ? "bubble-avatar" : undefined}>
          {item.lastOfRun && <PersonAvatar person={sender} size="sm" className="h-7 w-7 text-[10px]" />}
        </span>
      )}
      <Bubble
        message={message}
        album={item.album}
        tail={item.firstOfRun}
        senderLabel={sender && item.firstOfRun ? { name: personName(sender), hue: hueFor(sender.userId) } : null}
        quoteSenderName={quoteSender}
        highlighted={highlightedId === message.id}
        conversationId={conversationId}
        onRetry={onRetry}
        onReply={onReply}
        onReact={onReact}
        onJumpToMessage={onJumpToMessage}
      />
    </SelectableRow>
    </BlockedMessageGate>
  );
}

function Bubble({
  message,
  album,
  tail,
  senderLabel,
  quoteSenderName,
  highlighted,
  conversationId,
  onRetry,
  onReply,
  onReact,
  onJumpToMessage,
}: {
  message: StoredMessage;
  /** Photos sent together, this message first: shown as one grid (up-media MD-1). */
  album?: StoredMessage[] | undefined;
  tail: boolean;
  senderLabel?: { name: string; hue: number } | null;
  quoteSenderName?: string | null;
  highlighted?: boolean;
  conversationId: string;
  onRetry: (id: string) => void;
  onReply: (message: StoredMessage) => void;
  onReact: (id: string, emoji: string) => void;
  onJumpToMessage: (messageId: string) => void;
}) {
  const [lightbox, setLightbox] = React.useState<string | null>(null);
  const { messenger } = useMessenger();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [reacting, setReacting] = React.useState(false);
  const press = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const undecryptable = message.kind === "undecryptable";
  const actions = useMessageActions(message, conversationId, album);
  const time = bubbleTime(message.sentAt);
  const selfId = messenger?.selfId ?? "";
  const albumText = album ? albumCaptions(album, (photo) => (photo.attachment ? attachmentLabel(photo.attachment) : "")).join("\n") : null;

  const reactionSummary = React.useMemo(() => {
    const entries = Object.entries(message.reactions ?? {});
    if (entries.length === 0) return [];
    const grouped = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const [uid, emoji] of entries) {
      const existing = grouped.get(emoji);
      if (existing) {
        existing.count += 1;
        if (uid === selfId) existing.mine = true;
      } else {
        grouped.set(emoji, { emoji, count: 1, mine: uid === selfId });
      }
    }
    return [...grouped.values()];
  }, [message.reactions, selfId]);

  const startPress = (event: React.PointerEvent) => {
    if (event.pointerType !== "touch") return;
    press.current = setTimeout(() => setMenuOpen(true), 500);
  };
  const endPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };

  // A message reads in its own direction, whatever the app's (RC-3); its time sits where its last line ends.
  // So the side is left or right by the text, and not `start` or `end`, which go by the app.
  const textDir = textDirection((albumText ?? message.body ?? "").trim()) ?? (rightToLeft() ? "rtl" : "ltr");
  return (
    <div className={cn("flex max-w-[min(80%,34rem)] flex-col", message.mine ? "items-end" : "items-start")}>
      <div
        className={cn(
          "group relative w-full rounded-[18px] px-3 pb-1.5 pt-2 text-[16px] leading-[1.35] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring wide:text-[14.5px]",
          message.mine ? "bg-up-bubble-own text-up-bubble-own-foreground" : "bg-up-bubble-other text-foreground",
          tail && (message.mine ? "rounded-se-[6px]" : "rounded-ss-[6px]"),
          highlighted && "ring-2 ring-up-accent ring-offset-1",
        )}
        data-testid="bubble"
        tabIndex={-1}
        onKeyDown={(event) => {
          // RC-4: with the message itself focused, Enter (or the menu key) opens what can be done with it.
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
            event.preventDefault();
            setMenuOpen(true);
          }
        }}
        data-mine={message.mine ? "true" : "false"}
        data-message-id={message.id}
        data-kind={message.kind}
        data-highlighted={highlighted ? "true" : undefined}
        onPointerDown={startPress}
        onPointerUp={endPress}
        onPointerLeave={endPress}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuOpen(true);
        }}
      >
        {senderLabel && (
          <p
            className="mb-0.5 truncate text-xs font-semibold leading-4 text-[color:var(--sender-light)] dark:text-[color:var(--sender-dark)]"
            style={senderNameStyle(senderLabel.hue)}
            data-testid="bubble-sender"
          >
            {senderLabel.name}
          </p>
        )}
        {actions.header}
        {message.statusReply && <StatusReplyQuote reply={message.statusReply} mine={message.mine} />}
        {message.replyTo && (
          <button
            type="button"
            data-testid="bubble-quote"
            onClick={() => onJumpToMessage(message.replyTo!.messageId)}
            className="mb-1.5 block w-full rounded-md border-s-2 border-up-accent bg-black/5 px-2 py-1 text-start text-xs outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/10 dark:hover:bg-white/15"
          >
            <span className="block truncate font-semibold text-up-accent">{quoteSenderName ?? t("conversation.reply")}</span>
            <span className="block truncate text-muted-foreground">{actions.quote ?? quoteText(message.replyTo.excerpt)}</span>
          </button>
        )}
        {undecryptable ? (
          <p className="italic text-muted-foreground" data-testid="bubble-text">
            <LockKeyhole className="me-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
            {t("conversation.couldntDecryptThisMessage")}
            <MetaSpacer time={time} mine={false} />
            {actions.undecryptable}
          </p>
        ) : actions.deleted ? (
          <p className="italic text-muted-foreground">
            <Ban className="me-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
            <span data-testid="bubble-deleted">{actions.deleted}</span>
            <MetaSpacer time={time} mine={false} />
          </p>
        ) : (
          <>
            {album ? (
              <AlbumView album={album} onRetry={onRetry} />
            ) : message.attachment && (
              <AttachmentView attachment={message.attachment} onOpenImage={(url) => setLightbox(url)} />
            )}
            {message.preview && !message.attachment && <LinkPreviewCard preview={message.preview} body={message.body} />}
            {(albumText ?? (!message.attachment || (message.body && message.body !== attachmentLabel(message.attachment)))) ? (
              <p dir={textDir} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]" data-testid="bubble-text">
                {/* A message with mentions is drawn by the actions lane; its links are not made tappable yet. */}
                {albumText === null && actions.body ? actions.body : <LinkedText text={albumText ?? message.body ?? ""} />}
                <MetaSpacer time={actions.metaText + time} mine={message.mine} />
              </p>
            ) : (
              <p className="h-3" aria-hidden>
                <MetaSpacer time={time} mine={message.mine} />
              </p>
            )}
            {lightbox && <ImageLightbox url={lightbox} onClose={() => setLightbox(null)} />}
          </>
        )}
        {actions.overlays}
        <span className={cn("absolute bottom-1 flex items-center gap-0.5 text-[11px] leading-none", textDir === "rtl" ? "left-2" : "right-2", message.mine ? "text-up-bubble-own-meta" : "text-muted-foreground")}>
          {message.road === "mesh" && (
            <span title={t("conversation.carriedOverTheOfflineMesh")} aria-label={t("conversation.overTheMesh")} data-testid="road-mesh">
              <Radio className="h-3 w-3" aria-hidden />
            </span>
          )}
          {actions.meta}
          <time dateTime={message.sentAt} data-testid="bubble-time">
            {time}
          </time>
          {message.mine &&
            message.status &&
            !actions.deleted &&
            (message.status === "failed" ? (
              <button type="button" onClick={() => onRetry(message.id)} aria-label={t("conversation.notSentTryAgain")} data-testid="retry" className="text-up-bubble-own-danger">
                <Ticks status="failed" onOwnBubble />
              </button>
            ) : (
              <Ticks status={message.status} onOwnBubble />
            ))}
        </span>

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t("conversation.messageMenu")}
              data-testid="bubble-menu"
              className={cn(
                "absolute end-1 top-1 grid h-5 w-5 place-items-center rounded-full text-muted-foreground opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100",
                message.mine ? "bg-up-bubble-own" : "bg-up-bubble-other",
              )}
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={message.mine ? "end" : "start"} className="min-w-[180px]">
            {!undecryptable && !actions.deleted && (
              <>
                <div className="flex items-center justify-between gap-0.5 px-1.5 py-1" data-testid="reaction-picker">
                  {QUICK_REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      data-testid="reaction-option"
                      aria-label={t("conversation.reactWith", { emoji })}
                      onClick={() => {
                        setMenuOpen(false);
                        onReact(message.id, emoji);
                      }}
                      className="grid h-7 w-7 place-items-center rounded-full text-base transition-transform hover:scale-110 hover:bg-up-row"
                    >
                      {emoji}
                    </button>
                  ))}
                  {/* Any other emoji (up-media MD-8). */}
                  <button
                    type="button"
                    data-testid="reaction-more"
                    aria-label={t("conversation.reactWithAnotherEmoji")}
                    onClick={() => {
                      setMenuOpen(false);
                      setReacting(true);
                    }}
                    className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition-transform hover:scale-110 hover:bg-up-row"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem data-testid="menu-reply" onSelect={() => onReply(message)}>
                  <Reply className="h-4 w-4 opacity-70" /> {t("conversation.reply")}
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="menu-copy" onSelect={() => void navigator.clipboard?.writeText(message.body ?? "").catch(() => undefined)}>
                  <Copy className="h-4 w-4 opacity-70" /> {t("common.copy")}
                </DropdownMenuItem>
                {actions.menu}
              </>
            )}
            {message.mine && message.status === "failed" && (
              <DropdownMenuItem onSelect={() => onRetry(message.id)}>
                <RotateCw className="h-4 w-4 opacity-70" /> {t("common.tryAgain")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem data-testid="menu-delete" onSelect={() => void messenger?.deleteForMe(conversationId, message.id)}>
              <Trash2 className="h-4 w-4 opacity-70" /> {t("conversation.deleteForMe")}
            </DropdownMenuItem>
            {actions.menuEnd}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {reacting && <EmojiDialog open onOpenChange={setReacting} title={t("conversation.reactWithAnEmoji")} onPick={(emoji) => onReact(message.id, emoji)} />}
      {reactionSummary.length > 0 && (
        <div className="mt-0.5 flex flex-wrap gap-1 px-1" data-testid="bubble-reactions">
          {reactionSummary.map((r) => (
            <button
              key={r.emoji}
              type="button"
              data-testid="reaction-pill"
              data-mine={r.mine ? "true" : "false"}
              onClick={() => onReact(message.id, r.emoji)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none shadow-sm transition-colors",
                r.mine ? "border-up-accent bg-up-accent-soft text-foreground" : "border-border bg-up-pane text-foreground hover:bg-up-row",
              )}
            >
              <span>{r.emoji}</span>
              {r.count > 1 && <span className="text-[11px] tabular-nums text-muted-foreground">{r.count}</span>}
            </button>
          ))}
        </div>
      )}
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
    <span aria-hidden className="invisible ms-2 inline-flex items-center gap-0.5 align-bottom text-[11px] leading-none">
      {time}
      {mine && <span className="inline-block h-4 w-4" />}
    </span>
  );
}

/**
 * The composer row (design §3.3): emoji, a text field that grows to five
 * lines, and a round send button that appears when there is text. Enter sends
 * on wide screens; Shift+Enter is a new line. Attach arrives with UP5.
 */
export type { AttachInput };

export function Composer({
  onSend,
  linkPreviews,
  onAttach,
  onTyping,
  replyTo,
  onCancelReply,
  disabledReason,
  initialText = "",
  onTextChange,
  mentionable,
  conversationId,
}: {
  /** up-flow FL-3: the chat's draft, and where every change of the text goes. */
  initialText?: string;
  onTextChange?: (text: string) => void;
  /** The group's members, for the "@" picker (up-actions AC-6). */
  mentionable?: Mentionable[] | undefined;
  /** The chat this composer writes to: its attach menu then offers more than files (up-actions AC-7). */
  conversationId?: string | undefined;
  onSend?: (text: string, preview?: LinkPreview) => void | Promise<void>;
  /** Make a preview of a link being typed (up-media MD-5). Only where messages are end-to-end encrypted. */
  linkPreviews?: boolean;
  onAttach?: (file: AttachInput, caption?: string) => Promise<void>;
  onTyping?: (action: "started" | "stopped") => void;
  replyTo?: { quote: ReplyQuote; senderName: string } | null;
  onCancelReply?: () => void;
  disabledReason?: string;
}) {
  const [text, setText] = React.useState(initialText);
  const textChanged = React.useRef(false);
  React.useEffect(() => {
    // Not on mount: the draft the composer started from is already kept.
    if (textChanged.current) onTextChange?.(text);
    textChanged.current = true;
  }, [text]);
  const [picker, setPicker] = React.useState(false);
  const pickerRef = React.useRef<HTMLDivElement>(null);
  const emojiButton = React.useRef<HTMLButtonElement>(null);
  const caret = React.useRef<number | null>(null);
  const typingStopTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const disabled = !onSend;
  const fileInput = React.useRef<HTMLInputElement>(null);
  const [sending, setSending] = React.useState(false);
  const [attachError, setAttachError] = React.useState<string | null>(null);
  /** What was picked, open in the preview until it is sent or closed (up-media MD-1). */
  const [picked, setPicked] = React.useState<File[] | null>(null);
  // Files dragged onto the chat open the same preview (up-media MD-2).
  const root = React.useRef<HTMLDivElement>(null);
  const drop = useFileDrop({
    enabled: Boolean(onAttach) && picked === null,
    pane: () => root.current?.parentElement ?? null,
    onFiles: setPicked,
    label: t("conversation.dropFilesHereToSendThem"),
  });
  const voice = useVoiceNote();
  // One microphone (up-calls): while a call rings or is up there is no voice-note button, and a note being
  // recorded when a call begins stops there and waits to be listened to; nothing is sent and nothing is lost.
  const { call } = useCall();
  const inCall = call !== null && call.phase !== "ended";
  const stopVoice = voice.stop;
  const voicePhase = voice.phase;
  React.useEffect(() => {
    if (inCall && (voicePhase === "recording" || voicePhase === "paused")) void stopVoice();
  }, [inCall, voicePhase, stopVoice]);
  const link = useComposerLinkPreview(text, Boolean(linkPreviews) && !disabled);

  const attach = async (input: AttachInput, caption?: string) => {
    if (!onAttach) return;
    setAttachError(null);
    setSending(true);
    try {
      await onAttach(input, caption);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setAttachError(/25 MB|too large|413/i.test(message) ? t("conversation.filesCanBeAtMost25") : message || t("conversation.couldntSendThatFile"));
    } finally {
      setSending(false);
    }
  };

  const onPicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    setAttachError(null);
    if (files.length > 0) setPicked(files);
  };

  const finishVoice = async () => {
    const recorded = await voice.take();
    if (!recorded) return;
    await attach({
      bytes: new Uint8Array(await recorded.blob.arrayBuffer()),
      kind: "voice",
      mime: cleanMime(recorded.blob.type, "voice"),
      durationMs: recorded.durationMs,
      ...(recorded.waveform ? { waveform: recorded.waveform } : {}),
    });
  };

  React.useEffect(() => {
    return () => {
      if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    };
  }, []);

  const notifyTyping = (nextValue: string) => {
    if (!onTyping) return;
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    if (nextValue.trim() !== "") {
      onTyping("started");
      typingStopTimer.current = setTimeout(() => {
        onTyping("stopped");
      }, 4_000);
    } else {
      onTyping("stopped");
    }
  };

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
  const mention = useMentionPicker({ text, setText, field: ref, caret, people: mentionable });
  const hasText = text.trim() !== "";

  const send = () => {
    const value = text.trim();
    if (!value || !onSend) return;
    // Too long to send (HD-10): say so and keep the text, instead of dropping it.
    if (value.length > MAX_TEXT_LENGTH) {
      setAttachError(
        t("conversation.aMessageCanBeAtMost", { max: MAX_TEXT_LENGTH, count: value.length }),
      );
      return;
    }
    setAttachError(null);
    const preview = link.take();
    void Promise.resolve()
      .then(() => onSend(value, preview))
      .catch((error: unknown) => {
        // Not stored, so not sent: the text goes back in the box unless something new was typed.
        setAttachError(error instanceof Error && error.message ? error.message : t("conversation.couldntSendThatMessage"));
        setText((current) => (current === "" ? value : current));
      });
    tapFeedback();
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
    <div ref={root} className="shrink-0 border-t bg-up-pane">
      {drop.overlay}
      {replyTo && (
        <div
          className="flex items-center gap-2 border-b bg-up-row/60 px-3 py-1.5 text-xs wide:px-4"
          data-testid="reply-preview"
        >
          <div className="min-w-0 flex-1 border-s-2 border-up-accent ps-2">
            <p dir="auto" className="up-line truncate font-semibold text-up-accent">{replyTo.senderName}</p>
            <p className="truncate text-muted-foreground">{quoteText(replyTo.quote.excerpt)}</p>
          </div>
          <button
            type="button"
            aria-label={t("conversation.cancelReply")}
            data-testid="reply-cancel"
            onClick={onCancelReply}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {link.card}
      {attachError && (
        <p role="alert" className="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive wide:px-4" data-testid="attach-error">
          {attachError}
        </p>
      )}
      <footer
        className="relative flex items-end gap-2 px-2 py-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] wide:px-4"
        data-testid="composer"
      >
      {picker && (
        <EmojiPicker ref={pickerRef} className="absolute bottom-full start-2 z-20 mb-2" onPick={insert} onClose={() => setPicker(false)} />
      )}
      {mention.picker}
      {/* While a voice note is being recorded the bar needs the room (up-media MD-4). */}
      {voice.phase === "idle" && (
      <button
        ref={emojiButton}
        type="button"
        aria-label={t("conversation.emoji")}
        aria-expanded={picker}
        disabled={disabled}
        data-testid="emoji-button"
        onClick={() => setPicker((open) => !open)}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none wide:h-10 wide:w-10 hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <Smile className="h-5 w-5" />
      </button>
      )}
      {onAttach && voice.phase === "idle" && (
        <>
          <input ref={fileInput} type="file" multiple className="hidden" onChange={onPicked} data-testid="attach-input" />
          {picked && (
            <SendPreview
              files={picked}
              initialCaption={text.trim()}
              onClose={() => setPicked(null)}
              onSend={async (items) => {
                for (const { input, caption } of items) await onAttach(input, caption);
                // What was typed went as the first caption.
                setText("");
              }}
            />
          )}
          <AttachMenu conversationId={conversationId} disabled={disabled || sending} onPickFile={() => fileInput.current?.click()} />
        </>
      )}
      {voice.phase !== "idle" ? (
        <VoiceBar voice={voice} />
      ) : (
      <textarea
        ref={ref}
        rows={1}
        value={text}
        dir={text ? "auto" : undefined}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          notifyTyping(event.target.value);
        }}
        onPaste={(event) => {
          // A copied picture or file opens the preview (up-media MD-2); copied text pastes as text.
          const files = onAttach ? pastedFiles(event.clipboardData) : [];
          if (files.length === 0) return;
          event.preventDefault();
          setPicked(files);
        }}
        onKeyDown={(event) => {
          if (mention.onKeyDown(event)) return;
          // Enter sends on wide screens; a phone's Enter makes a new line.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(min-width: 641px)").matches) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={disabled ? (disabledReason ?? t("common.message")) : t("common.message")}
        aria-label={t("common.message")}
        {...COMPOSER_FIELD}
        data-testid="composer-input"
        className="max-h-[120px] min-h-11 flex-1 resize-none rounded-[1.375rem] border border-transparent bg-up-row px-4 py-3 text-[16px] wide:min-h-10 wide:px-3.5 wide:py-2.5 leading-5 wide:text-[14.5px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent disabled:cursor-not-allowed disabled:opacity-70"
      />
      )}
      {sending && <span className="grid h-10 w-6 shrink-0 place-items-center text-xs text-muted-foreground" data-testid="attach-sending" aria-label={t("conversation.sendingFile")}>…</span>}
      {!hasText && !disabled && onAttach && voice.supported && (!inCall || voice.phase !== "idle") && (
        <VoiceButton
          voice={voice}
          disabled={sending}
          onSend={() => void finishVoice()}
          onError={(error) => setAttachError(captureProblem("microphone", error, upPlatform()))}
        />
      )}
      {hasText && !disabled && (
        <button
          type="button"
          aria-label={t("common.send")}
          onClick={send}
          data-testid="composer-send"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground wide:h-10 wide:w-10 outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <SendHorizontal className="h-5 w-5" />
        </button>
      )}
      </footer>
    </div>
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
