"use client";

/**
 * What a bubble can do to its message beyond reply, copy and delete for me
 * (up-actions): the extra menu items, the dialogs they open, and the marks
 * they leave beside the time. conversation.tsx's bubble calls
 * `useMessageActions` and places the parts; each action's own screen lives
 * in this folder.
 */
import * as React from "react";
import { CheckCircle2, Forward, Info, Pencil, Star, StarOff, Trash } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { canDeleteForEveryone, deleteForEveryone, deletedLabel } from "@/lib/up/actions/delete";
import { canEdit } from "@/lib/up/actions/edit";
import { canForward } from "@/lib/up/actions/forward";
import { canStar, setStarred } from "@/lib/up/actions/star";
import type { LastMessage, StoredMessage } from "@/lib/up/message-store";
import { useConversations, useMessenger } from "../messenger-provider";
import { EditMessageDialog } from "./edit-message";
import { MessageInfoDialog } from "./message-info";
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
  return {
    header:
      message.forwarded && !deleted ? (
        <p className="mb-0.5 flex items-center gap-1 text-xs italic leading-4 text-muted-foreground" data-testid="bubble-forwarded">
          <Forward className="h-3 w-3" aria-hidden /> Forwarded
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
            {message.starredAt ? "Unstar" : "Star"}
          </DropdownMenuItem>
        )}
        {selection && whole.some(canForward) && (
          <DropdownMenuItem data-testid="menu-forward" onSelect={() => selection.forward(whole.filter(canForward))}>
            <Forward className="h-4 w-4 opacity-70" /> Forward
          </DropdownMenuItem>
        )}
        {message.mine && message.kind === "text" && conversation && (
          <DropdownMenuItem data-testid="menu-info" onSelect={() => setShowingInfo(true)}>
            <Info className="h-4 w-4 opacity-70" /> Info
          </DropdownMenuItem>
        )}
        {canEdit(message, now) && (
          <DropdownMenuItem data-testid="menu-edit" onSelect={() => setEditing(true)}>
            <Pencil className="h-4 w-4 opacity-70" /> Edit
          </DropdownMenuItem>
        )}
      </>
    ),
    menuEnd: (
      <>
        {selection && isSelectable(message) && (
          <DropdownMenuItem data-testid="menu-select" onSelect={() => selection.start(message.id)}>
            <CheckCircle2 className="h-4 w-4 opacity-70" /> Select
          </DropdownMenuItem>
        )}
        {whole.every((item) => canDeleteForEveryone(item, conversation, selfId, now)) && (
          <DropdownMenuItem data-testid="menu-delete-everyone" onSelect={() => setDeleting(true)}>
            <Trash className="h-4 w-4 opacity-70" /> Delete for everyone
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
            title={whole.length > 1 ? `Delete ${whole.length} photos for everyone?` : "Delete for everyone?"}
            description={
              message.mine
                ? `${whole.length > 1 ? "They are" : "The message is"} removed from every device in this chat. People may have seen ${whole.length > 1 ? "them" : "it"} already.`
                : `As an admin you can remove ${whole.length > 1 ? "these photos" : "this message"} from every device in the group.`
            }
            confirmLabel="Delete for everyone"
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
          <span title="Starred" aria-label="Starred" role="img" data-testid="bubble-starred">
            <Star className="h-3 w-3 fill-current" aria-hidden />
          </span>
        )}
        {edited && <span className="mr-0.5" data-testid="bubble-edited">edited</span>}
      </>
    ),
    // The spacer is text: two characters stand in for the star's width.
    metaText: `${starred ? "★ " : ""}${edited ? "edited " : ""}`,
    deleted,
    quote: message.quoteDeleted ? "Deleted message" : null,
  };
}

/** The chat list's preview of a conversation's last message, where an action changes how it reads. */
export function actionPreview(last: LastMessage): string | null {
  // The list knows who sent the message, not who deleted it: the neutral wording.
  return last.deleted ? "This message was deleted" : null;
}
