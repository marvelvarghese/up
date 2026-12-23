"use client";

/**
 * The starred messages (up-actions AC-4): one list for Settings (every chat)
 * and for a chat's info (that chat). Read from this device's encrypted
 * store; a row opens its chat at the message.
 */
import { locale, t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { Star } from "lucide-react";
import { attachmentLabel } from "@/lib/up/attachments";
import { attachmentText } from "@/lib/up/last-words";
import { starredMessages } from "@/lib/up/actions/star";
import type { StoredMessage } from "@/lib/up/message-store";
import { personName } from "@/lib/up/people";
import { chatPath } from "@/lib/up/routes";
import { useConversations, useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";
import { openChatAt } from "./open-at";

/** This device's starred messages, kept current as stars change. Null while loading. */
export function useStarredMessages(conversationId?: string): StoredMessage[] | null {
  const { messenger } = useMessenger();
  const [messages, setMessages] = React.useState<StoredMessage[] | null>(null);
  React.useEffect(() => {
    setMessages(null);
    if (!messenger) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      void starredMessages(messenger.store, conversationId).then((list) => {
        if (!cancelled) setMessages(list);
      });
    load();
    const unsubscribe = messenger.subscribe((event) => {
      if (event.type !== "messages" && event.type !== "removed") return;
      if (conversationId && event.conversationId !== conversationId) return;
      // A burst of changes (a page of receipts) is one reload.
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 150);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [messenger, conversationId]);
  return messages;
}

function when(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(locale(), { day: "numeric", month: "short", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/**
 * `conversationId`: only that chat's (a chat's info). Without it: every
 * chat's (Settings), each row saying which chat it is in.
 */
export function StarredList({ conversationId, emptyHint }: { conversationId?: string; emptyHint?: string }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const conversations = useConversations();
  const { messenger } = useMessenger();
  const messages = useStarredMessages(conversationId);
  const selfId = messenger?.selfId ?? "";

  const nameOf = (userId: string) => {
    if (userId === selfId) return t("common.you");
    const person = people.data?.people.find((candidate) => candidate.userId === userId);
    return personName(person ?? { userId, displayName: null, email: null });
  };
  const chatOf = (id: string) => {
    const conversation = conversations?.find((candidate) => candidate.id === id);
    if (!conversation) return t("common.chat");
    if (conversation.kind === "group") return conversation.groupName || t("common.group");
    return conversation.peerUserId ? nameOf(conversation.peerUserId) : t("common.chat");
  };

  if (messages === null) return <p className="px-5 py-4 text-xs text-muted-foreground">{t("common.loading2")}</p>;
  if (messages.length === 0) {
    return (
      <p className="px-5 py-4 text-xs text-muted-foreground" data-testid="starred-empty">
        {emptyHint ?? t("starred.noStarredMessagesStarAMessage")}
      </p>
    );
  }
  return (
    <ul data-testid="starred-list" aria-label={t("starred.starredMessages")}>
      {messages.map((message, index) => {
        const text = message.attachment && (!message.body || message.body === attachmentLabel(message.attachment)) ? attachmentText(message.attachment) : (message.body ?? "");
        return (
          <li key={message.id} className={index > 0 ? "border-t" : undefined}>
            <Link
              href={chatPath(org.slug, message.conversationId)}
              onClick={() => openChatAt(message.conversationId, message.id)}
              data-testid="starred-row"
              className="flex min-h-11 items-start gap-3 px-5 py-3 outline-none hover:bg-up-row focus-visible:bg-up-row"
            >
              <Star className="mt-0.5 h-4 w-4 shrink-0 fill-amber-400 text-amber-500" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-foreground">{nameOf(message.senderUserId)}</span>
                    {!conversationId && <span> · {chatOf(message.conversationId)}</span>}
                  </span>
                  <time dateTime={message.sentAt} className="shrink-0">
                    {when(message.sentAt)}
                  </time>
                </span>
                <span dir="auto" className="mt-0.5 line-clamp-2 block whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]" data-testid="starred-text">
                  {text}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The block a chat's info shows: a heading and that chat's starred messages. */
export function StarredInChat({ conversationId }: { conversationId: string }) {
  return (
    <section className="mb-4 border-y bg-up-pane" aria-labelledby="starred-heading" data-testid="starred-in-chat">
      <h3 id="starred-heading" className="flex items-center gap-2 px-5 pt-3.5 text-sm font-medium">
        <Star className="h-4 w-4 text-muted-foreground" aria-hidden /> {t("starred.starredMessages")}
      </h3>
      <StarredList conversationId={conversationId} emptyHint={t("starred.noStarredMessagesInThisChat")} />
    </section>
  );
}
