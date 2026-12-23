"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Check, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { forwardMessages, type ForwardTarget } from "@/lib/up/actions/forward";
import { mayPost } from "@/lib/up/groups/settings";
import type { ConversationRecord, StoredMessage } from "@/lib/up/message-store";
import { personName, type Person } from "@/lib/up/people";
import { GroupAvatar, PersonAvatar } from "../avatar";
import { useConversations, useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";

interface Row {
  key: string;
  title: string;
  target: ForwardTarget;
  person: Person | null;
  group: ConversationRecord | null;
}

/** Choose one or more chats and pass the messages on to them (up-actions AC-3). */
export function ForwardDialog({
  messages,
  excludeConversationId,
  onClose,
}: {
  messages: StoredMessage[];
  /** A chat to leave out of the list, or null to offer every chat (the one the messages are in included). */
  excludeConversationId: string | null;
  /** `sent`: the messages went out (to at least one chat). */
  onClose: (sent: boolean) => void;
}) {
  const { org, user } = useWorkspace();
  const people = usePeople(org.id);
  const conversations = useConversations();
  const { messenger } = useMessenger();
  const [query, setQuery] = React.useState("");
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const rows = React.useMemo<Row[]>(() => {
    const everyone = (people.data?.people ?? []).filter((person) => person.userId !== user.id);
    const byId = new Map(everyone.map((person) => [person.userId, person]));
    const out: Row[] = [];
    const withChat = new Set<string>();
    const chats = [...(conversations ?? [])]
      .filter((conversation) => !conversation.left && conversation.id !== excludeConversationId)
      // up-groups GR-2: not a group where only admins send and this member is not one.
      .filter((conversation) => mayPost(conversation, user.id))
      .filter((conversation) => conversation.kind === "group" || conversation.last !== null)
      .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1));
    for (const conversation of chats) {
      if (conversation.kind === "group") {
        out.push({ key: conversation.id, title: conversation.groupName || t("common.group"), target: { conversationId: conversation.id }, person: null, group: conversation });
      } else if (conversation.peerUserId) {
        const person = byId.get(conversation.peerUserId);
        // Someone who left the workspace cannot be sent to.
        if (!person) continue;
        withChat.add(person.userId);
        out.push({ key: conversation.id, title: personName(person), target: { conversationId: conversation.id }, person, group: null });
      }
    }
    // People with no chat yet: their direct chat is opened on send.
    for (const person of everyone) {
      if (!withChat.has(person.userId)) out.push({ key: person.userId, title: personName(person), target: { userId: person.userId }, person, group: null });
    }
    return out;
  }, [people.data, conversations, excludeConversationId, user.id]);

  const needle = query.trim().toLowerCase();
  const visible = needle ? rows.filter((row) => row.title.toLowerCase().includes(needle)) : rows;
  const targets = rows.filter((row) => chosen.has(row.key));

  const toggle = (key: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const send = async () => {
    if (!messenger || targets.length === 0 || sending) return;
    setSending(true);
    setError(null);
    const outcome = await forwardMessages(messenger, messages, targets.map((row) => row.target));
    if (outcome.failed.length === 0) return onClose(true);
    setSending(false);
    setError(outcome.sent > 0 ? t("forwardDialog.someChatsCouldNotBeOpened") : t("forwardDialog.thoseChatsCouldNotBeOpened"));
    if (outcome.sent > 0) setChosen(new Set());
  };

  const count = messages.length;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose(false)}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="forward-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("forwardDialog.forwardMessages", { count })}</DialogTitle>
          <DialogDescription>{t("forwardDialog.chooseOneOrMoreChatsEach")}</DialogDescription>
        </DialogHeader>
        <label className="relative block">
          <span className="sr-only">{t("forwardDialog.searchChats")}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("forwardDialog.searchChats")}
            data-testid="forward-search"
            className="h-9 w-full rounded-full border border-transparent bg-up-row ps-9 pe-3 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:text-sm"
          />
        </label>
        <ul className="scrollbar-thin -mx-1 max-h-[45dvh] overflow-y-auto" aria-label={t("forwardDialog.chats")}>
          {visible.map((row) => {
            const on = chosen.has(row.key);
            return (
              <li key={row.key}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  data-testid="forward-target"
                  onClick={() => toggle(row.key)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {row.group ? (
                    <GroupAvatar conversationId={row.group.id} photo={row.group.groupPhoto} size="sm" className="h-9 w-9" />
                  ) : row.person ? (
                    <PersonAvatar person={row.person} size="sm" className="h-9 w-9" />
                  ) : null}
                  <span dir="auto" className="up-line min-w-0 flex-1 truncate font-medium">{row.title}</span>
                  <span
                    aria-hidden
                    className={cn(
                      "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                      on ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/50",
                    )}
                  >
                    {on && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              </li>
            );
          })}
          {visible.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-muted-foreground">{rows.length === 0 ? t("forwardDialog.thereIsNoOneToForward") : t("forwardDialog.noChatMatches")}</li>
          )}
        </ul>
        {error && (
          <p role="alert" className="px-1 text-xs text-destructive" data-testid="forward-error">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={() => onClose(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void send()} disabled={targets.length === 0 || sending || !messenger} data-testid="forward-send">
            {targets.length > 1 ? t("forwardDialog.forwardToChats", { count: targets.length }) : t("forwardDialog.forward")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
