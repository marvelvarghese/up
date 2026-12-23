"use client";

/**
 * What a bubble can do to its message beyond reply, copy and delete for me
 * (up-actions): the extra menu items, the dialogs they open, and the marks
 * they leave beside the time. conversation.tsx's bubble calls
 * `useMessageActions` and places the parts; each action's own screen lives
 * in this folder.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import { AtSign, CheckCircle2, Flag, Forward, Info, Pencil, Star, StarOff, Trash } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { canDeleteForEveryone, deleteForEveryone, deletedLabel } from "@/lib/up/actions/delete";
import { canEdit } from "@/lib/up/actions/edit";
import { canForward } from "@/lib/up/actions/forward";
import { bodyParts } from "@/lib/up/actions/mentions";
import { canStar, setStarred } from "@/lib/up/actions/star";
import type { ConversationRecord, LastMessage, StoredMessage } from "@/lib/up/message-store";
import { personName } from "@/lib/up/people";
import { useConversations, useMessenger } from "../messenger-provider";
import { useReporting } from "../safety/reporting";
import { usePeople, useWorkspace } from "../workspace-context";
import { EditMessageDialog } from "./edit-message";
import { PollView } from "./poll";
import { ContactCard, LocationCard } from "./share";
import { MessageInfoDialog } from "./message-info";
import { AskAgain } from "./resend";
import { isSelectable, useSelection } from "./selection";

export interface MessageActions {
  /** Items for the bubble's menu, after Copy. */
  menu: React.ReactNode;
  /** Items for the end of the bubble's menu, after "Delete for me". */
  menuEnd: React.ReactNode;
  /** Marks at the top of the bubble ("Forwarded"). */
  header: React.ReactNode;
  /** Dialogs, outside the menu. */
  overlays: React.ReactNode;
  /** Marks shown before the time ("edited"). */
  meta: React.ReactNode;
  /** The same marks as text, for the invisible spacer that keeps room for them. */
  metaText: string;
  /** Deleted for everyone: the line the bubble shows in place of the message. Null otherwise. */
  deleted: string | null;
  /** The quote of a reply whose original was deleted for everyone. Null: show the stored excerpt. */
  quote: string | null;
  /** The text with its mentions marked and named as the members are named now. Null: show the stored body. */
  body: React.ReactNode | null;
  /** Under a message that would not open: asking its sender to send it again (AC-9). */
  undecryptable: React.ReactNode;
}

/**
 * `album`: the photos an album bubble stands for (up-media MD-1), the first
 * of which is `message`. What takes a message back takes all of them back.
 */
export function useMessageActions(message: StoredMessage, conversationId: string, album?: StoredMessage[]): MessageActions {
  const { messenger } = useMessenger();
  const conversation = useConversations()?.find((candidate) => candidate.id === conversationId) ?? null;
  const selfId = messenger?.selfId ?? "";
  const [editing, setEditing] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [showingInfo, setShowingInfo] = React.useState(false);
  const deleted = message.kind === "text" && message.deletedBy ? deletedLabel(message, selfId) : null;
  const edited = message.kind === "text" && !deleted && Boolean(message.editedAt);
  const starred = !deleted && Boolean(message.starredAt) && canStar(message);
  const now = Date.now();
  const whole = album?.length ? album : [message];
  const selection = useSelection();
  // up-safety SF-2: Report, on other people's messages.
  const reporting = useReporting();
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const body =
    message.kind === "text" && !deleted && message.poll ? (
      <PollView message={message} conversationId={conversationId} canVote={Boolean(conversation) && !conversation?.left} />
    ) : message.kind === "text" && !deleted && message.location ? (
      <LocationCard location={message.location} />
    ) : message.kind === "text" && !deleted && message.contact ? (
      <ContactCard contact={message.contact} />
    ) : message.kind === "text" && !deleted && message.body && message.mentionSpans?.length
      ? bodyParts(message.body, message, (userId) => {
          const person = people.data?.people.find((candidate) => candidate.userId === userId);
          return person ? personName(person) : null;
        }).map((part, index) =>
          "userId" in part ? (
            <span
              key={index}
              className={part.userId === selfId ? "rounded bg-up-accent/15 px-0.5 font-semibold text-up-accent" : "font-medium text-up-accent"}
              data-testid="mention"
              data-user-id={part.userId}
            >
              {part.text}
            </span>
          ) : (
            <React.Fragment key={index}>{part.text}</React.Fragment>
          ),
        )
      : null;
  return {
    body,
    undecryptable: <AskAgain message={message} conversationId={conversationId} canAsk={Boolean(conversation) && !conversation?.left} />,
    header:
      message.forwarded && !deleted ? (
        <p className="mb-0.5 flex items-center gap-1 text-xs italic leading-4 text-muted-foreground" data-testid="bubble-forwarded">
          <Forward className="h-3 w-3" aria-hidden /> {t("messageActions.forwarded")}
        </p>
      ) : null,
    menu: (
      <>
        {messenger && canStar(message) && (
          <DropdownMenuItem
            data-testid="menu-star"
            onSelect={() => {
              // An album bubble stands for every photo in it: star or unstar them together.
              for (const item of whole) void setStarred(messenger, conversationId, item.id, !message.starredAt).catch(() => undefined);
            }}
          >
            {message.starredAt ? <StarOff className="h-4 w-4 opacity-70" /> : <Star className="h-4 w-4 opacity-70" />}
            {message.starredAt ? t("messageActions.unstar") : t("messageActions.star")}
          </DropdownMenuItem>
        )}
        {selection && whole.some(canForward) && (
          <DropdownMenuItem data-testid="menu-forward" onSelect={() => selection.forward(whole.filter(canForward))}>
            <Forward className="h-4 w-4 opacity-70" /> {t("messageActions.forward")}
          </DropdownMenuItem>
        )}
        {message.mine && message.kind === "text" && conversation && (
          <DropdownMenuItem data-testid="menu-info" onSelect={() => setShowingInfo(true)}>
            <Info className="h-4 w-4 opacity-70" /> {t("messageActions.info")}
          </DropdownMenuItem>
        )}
        {canEdit(message, now) && (
          <DropdownMenuItem data-testid="menu-edit" onSelect={() => setEditing(true)}>
            <Pencil className="h-4 w-4 opacity-70" /> {t("messageActions.edit")}
          </DropdownMenuItem>
        )}
      </>
    ),
    menuEnd: (
      <>
        {selection && isSelectable(message) && (
          <DropdownMenuItem data-testid="menu-select" onSelect={() => selection.start(message.id)}>
            <CheckCircle2 className="h-4 w-4 opacity-70" /> {t("messageActions.select")}
          </DropdownMenuItem>
        )}
        {!message.mine && message.kind === "text" && !deleted && (
          <DropdownMenuItem
            data-testid="menu-report"
            onSelect={() => reporting.open({ userId: message.senderUserId, conversationId, messageId: message.id })}
          >
            <Flag className="h-4 w-4 opacity-70" /> {t("messageActions.report")}
          </DropdownMenuItem>
        )}
        {whole.every((item) => canDeleteForEveryone(item, conversation, selfId, now)) && (
          <DropdownMenuItem data-testid="menu-delete-everyone" onSelect={() => setDeleting(true)}>
            <Trash className="h-4 w-4 opacity-70" /> {t("messageActions.deleteForEveryone")}
          </DropdownMenuItem>
        )}
      </>
    ),
    overlays: (
      <>
        {editing && <EditMessageDialog message={message} conversationId={conversationId} onClose={() => setEditing(false)} />}
        {showingInfo && conversation && <MessageInfoDialog message={message} conversation={conversation} onClose={() => setShowingInfo(false)} />}
        {deleting && (
          <ConfirmDialog
            open
            onOpenChange={(open) => !open && setDeleting(false)}
            title={whole.length > 1 ? t("messageActions.deletePhotosForEveryone", { count: whole.length }) : t("messageActions.deleteForEveryone2")}
            description={
              message.mine
                ? t("messageActions.removedEverywhere", { count: whole.length })
                : t("messageActions.adminCanRemove", { count: whole.length })
            }
            confirmLabel={t("messageActions.deleteForEveryone")}
            onConfirm={async () => {
              if (messenger) for (const item of whole) await deleteForEveryone(messenger.actions, conversationId, item.id).catch(() => undefined);
              setDeleting(false);
            }}
          />
        )}
      </>
    ),
    meta: (
      <>
        {starred && (
          <span title={t("messageActions.starred")} aria-label={t("messageActions.starred")} role="img" data-testid="bubble-starred">
            <Star className="h-3 w-3 fill-current" aria-hidden />
          </span>
        )}
        {edited && <span className="mr-0.5" data-testid="bubble-edited">{t("messageActions.edited")}</span>}
      </>
    ),
    // The spacer is text: two characters stand in for the star's width.
    metaText: `${starred ? "★ " : ""}${edited ? `${t("messageActions.edited")} ` : ""}`,
    deleted,
    quote: message.quoteDeleted ? t("messageActions.deletedMessage") : null,
  };
}

/** The chat list's preview of a conversation's last message, where an action changes how it reads. */
export function actionPreview(last: LastMessage): string | null {
  // The list knows who sent the message, not who deleted it: the neutral wording.
  return last.deleted ? t("messageActions.thisMessageWasDeleted") : null;
}

/** The chat row's mark for a chat where a message mentioning this member has not been read. */
export function MentionMark({ conversation }: { conversation: ConversationRecord }) {
  if (!conversation.mentioned) return null;
  return (
    <span
      className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground"
      title={t("messageActions.youWereMentioned")}
      aria-label={t("messageActions.youWereMentioned")}
      role="img"
      data-testid="chat-row-mention"
    >
      <AtSign className="h-3 w-3" aria-hidden />
    </span>
  );
}
