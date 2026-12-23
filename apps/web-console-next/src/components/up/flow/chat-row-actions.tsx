"use client";

import { rightToLeft } from "@/lib/i18n";
import * as React from "react";
import { Archive, ArchiveRestore, Bell, BellOff, Mail, MailOpen, Pin, PinOff, Trash2, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { chatAction, chatActions, runChatAction, type ChatAction, type ChatActionId } from "@/lib/up/flow/chat-actions";
import { REVEAL_BUTTON_WIDTH, type SwipeSide } from "@/lib/up/flow/gestures";
import { MUTE_CHOICES, muteDescription, muteUntil } from "@/lib/up/flow/mute";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import type { ConversationRecord } from "@/lib/up/message-store";
import type { NavStyle } from "@/lib/up/platform";
import { useMessenger } from "../messenger-provider";
import { useRowGestures } from "./use-row-gestures";

/** The icon of an action as it would be taken now. */
export function chatActionIcon(action: ChatAction): LucideIcon {
  switch (action.id) {
    case "pin":
      return action.active ? PinOff : Pin;
    case "mute":
      return action.active ? Bell : BellOff;
    case "archive":
      return action.active ? ArchiveRestore : Archive;
    case "unread":
      return action.active ? MailOpen : Mail;
    case "delete":
      return Trash2;
  }
}

export interface ChatActionHost {
  /** Take an action on a chat; "delete" asks first. */
  act: (conversation: ConversationRecord, id: ChatActionId) => void;
  /** Open the chat's actions as a sheet (a long-press on a phone). */
  openSheet: (conversation: ConversationRecord) => void;
  /** The sheet and the confirmation: render once. */
  host: React.ReactNode;
}

/**
 * The actions of a chat (up-flow FL-1) for a screen that offers them: the
 * chat list, contact info, group info. `nameOf` names a chat for the sheet's
 * title and the confirmation; `onDeleted` runs once a chat has been deleted.
 */
export function useChatActionHost(options: {
  conversations: readonly ConversationRecord[];
  nameOf: (conversation: ConversationRecord) => string;
  onDeleted?: (conversation: ConversationRecord) => void;
}): ChatActionHost {
  const { messenger } = useMessenger();
  const [sheetFor, setSheetFor] = React.useState<string | null>(null);
  const [deleteFor, setDeleteFor] = React.useState<string | null>(null);
  const [muteFor, setMuteFor] = React.useState<string | null>(null);
  const find = (id: string | null) => (id ? (options.conversations.find((conversation) => conversation.id === id) ?? null) : null);
  const sheetConversation = find(sheetFor);
  const deleteConversation = find(deleteFor);
  const muteConversation = find(muteFor);

  const act = (conversation: ConversationRecord, id: ChatActionId) => {
    if (!messenger) return;
    if (id === "delete") {
      setDeleteFor(conversation.id);
      return;
    }
    // Muting asks for how long (FL-2); unmuting does not ask.
    if (id === "mute" && !chatAction(conversation, "mute").active) {
      setMuteFor(conversation.id);
      return;
    }
    void runChatAction(messenger, conversation, id);
  };

  const host = (
    <>
      <Sheet open={sheetConversation !== null} onOpenChange={(open) => !open && setSheetFor(null)}>
        {sheetConversation && (
          <SheetContent side="bottom" className="gap-1 rounded-t-2xl px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-3" data-testid="chat-actions-sheet">
            <SheetTitle className="truncate px-3 pe-12 text-base" data-testid="chat-actions-title">
              {options.nameOf(sheetConversation)}
            </SheetTitle>
            <SheetDescription className="sr-only">{FLOW_STRINGS.chatOptionsFor(options.nameOf(sheetConversation))}</SheetDescription>
            <ul className="mt-1">
              {chatActions(sheetConversation).map((action) => {
                const Icon = chatActionIcon(action);
                return (
                  <li key={action.id}>
                    <button
                      type="button"
                      data-testid={`chat-sheet-${action.id}`}
                      onClick={() => {
                        setSheetFor(null);
                        act(sheetConversation, action.id);
                      }}
                      className={cn(
                        "flex min-h-12 w-full items-center gap-4 rounded-xl px-3 text-start text-[16px] outline-none hover:bg-up-row focus-visible:bg-up-row",
                        action.destructive && "text-destructive",
                      )}
                    >
                      <Icon className="h-5 w-5 shrink-0 opacity-80" aria-hidden />
                      {action.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </SheetContent>
        )}
      </Sheet>
      <Dialog open={muteConversation !== null} onOpenChange={(open) => !open && setMuteFor(null)}>
        {muteConversation && (
          <DialogContent className="max-w-sm gap-3" data-testid="mute-dialog">
            <DialogHeader>
              <DialogTitle>{FLOW_STRINGS.muteTitle}</DialogTitle>
              <DialogDescription>{FLOW_STRINGS.muteBody}</DialogDescription>
            </DialogHeader>
            <ul>
              {MUTE_CHOICES.map((choice) => (
                <li key={choice.id}>
                  <button
                    type="button"
                    data-testid={`mute-${choice.id}`}
                    onClick={() => {
                      setMuteFor(null);
                      void messenger?.setMutedUntil(muteConversation.id, muteUntil(choice.id, Date.now()));
                    }}
                    className="flex min-h-12 w-full items-center rounded-xl px-3 text-start text-[16px] outline-none hover:bg-up-row focus-visible:bg-up-row wide:text-sm"
                  >
                    {choice.label}
                  </button>
                </li>
              ))}
            </ul>
          </DialogContent>
        )}
      </Dialog>
      <ConfirmDialog
        open={deleteConversation !== null}
        onOpenChange={(open) => !open && setDeleteFor(null)}
        title={FLOW_STRINGS.deleteTitle}
        description={
          deleteConversation
            ? deleteConversation.kind === "group"
              ? FLOW_STRINGS.deleteGroupBody(options.nameOf(deleteConversation))
              : FLOW_STRINGS.deleteDirectBody(options.nameOf(deleteConversation))
            : ""
        }
        confirmLabel={FLOW_STRINGS.deleteConfirm}
        cancelLabel={FLOW_STRINGS.cancel}
        onConfirm={async () => {
          if (!messenger || !deleteConversation) return;
          await messenger.deleteChat(deleteConversation.id);
          options.onDeleted?.(deleteConversation);
        }}
      />
    </>
  );

  return { act, openSheet: (conversation) => setSheetFor(conversation.id), host };
}

/** The actions as the items of a dropdown menu (the hover button and right-click on a computer). */
export function ChatActionMenuItems({ conversation, onAction }: { conversation: ConversationRecord; onAction: (id: ChatActionId) => void }) {
  return (
    <>
      {chatActions(conversation).map((action) => {
        const Icon = chatActionIcon(action);
        return (
          <React.Fragment key={action.id}>
            {action.destructive && <DropdownMenuSeparator />}
            <DropdownMenuItem
              data-testid={`chat-action-${action.id}`}
              onSelect={() => onAction(action.id)}
              className={cn(action.destructive && "text-destructive focus:text-destructive")}
            >
              <Icon className="h-4 w-4 opacity-70" />
              {action.label}
            </DropdownMenuItem>
          </React.Fragment>
        );
      })}
    </>
  );
}

/** The actions as rows of an info screen (contact info, group info). */
export function ChatActionsSection({
  conversation,
  name,
  onDeleted,
}: {
  conversation: ConversationRecord;
  name: string;
  onDeleted?: () => void;
}) {
  const actions = useChatActionHost({ conversations: [conversation], nameOf: () => name, ...(onDeleted ? { onDeleted } : {}) });
  return (
    <section className="mt-4 border-y bg-up-pane" aria-label={FLOW_STRINGS.chatActionsHeading} data-testid="chat-actions-section">
      {chatActions(conversation).map((action, index) => {
        const Icon = chatActionIcon(action);
        return (
          <button
            key={action.id}
            type="button"
            data-testid={`info-action-${action.id}`}
            data-active={action.active ? "true" : "false"}
            onClick={() => actions.act(conversation, action.id)}
            className={cn(
              "flex min-h-12 w-full items-center gap-4 px-5 py-3 text-start text-sm font-medium outline-none hover:bg-up-row focus-visible:bg-up-row",
              index > 0 && "border-t",
              action.destructive && "text-destructive",
            )}
          >
            <Icon className={cn("h-5 w-5 shrink-0", action.destructive ? "text-destructive" : "text-muted-foreground")} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block">{action.label}</span>
              {action.id === "mute" && action.active && (
                <span className="block text-xs font-normal text-muted-foreground" data-testid="info-mute-until">
                  {muteDescription(conversation, new Date())}
                </span>
              )}
            </span>
          </button>
        );
      })}
      {actions.host}
    </section>
  );
}

const SWIPE_SIDES: Record<SwipeSide, readonly ChatActionId[]> = {
  // Swiping right uncovers the leading edge.
  leading: ["pin", "mute"],
  trailing: ["archive"],
};
const SWIPE_COLOUR: Record<ChatActionId, string> = {
  pin: "bg-up-accent text-up-accent-foreground",
  mute: "bg-slate-600 text-white",
  archive: "bg-emerald-700 text-white",
  unread: "bg-up-accent text-up-accent-foreground",
  delete: "bg-destructive text-destructive-foreground",
};

/**
 * A chat row that can be long-pressed and swiped (up-flow FL-1). Apple's
 * style reveals buttons that stay until tapped (right: Pin and Mute; left:
 * Archive). Material's acts when the row is let go far enough (right: pin;
 * left: archive) and shows what it will do behind the row.
 */
export function SwipeableChatRow({
  conversation,
  style,
  onAction,
  onLongPress,
  children,
}: {
  conversation: ConversationRecord;
  style: NavStyle;
  onAction: (id: ChatActionId) => void;
  onLongPress: () => void;
  children: React.ReactNode;
}) {
  const sides = React.useMemo(
    () => ({
      leading: style === "ios" ? SWIPE_SIDES.leading : SWIPE_SIDES.leading.slice(0, 1),
      trailing: SWIPE_SIDES.trailing,
    }),
    [style],
  );
  const gestures = useRowGestures({
    style,
    buttons: { leading: sides.leading.length, trailing: sides.trailing.length },
    onLongPress,
    onCommit: (side) => onAction(sides[side][0]!),
  });
  const { offset, dragging, revealed } = gestures;
  const shown: SwipeSide | null = offset > 0 ? "leading" : offset < 0 ? "trailing" : null;

  return (
    <div className="group relative overflow-hidden rounded-xl" data-testid="chat-row-swipe" data-swipe-style={style} data-revealed={revealed ?? "none"}>
      {shown && (
        <div
          className={cn("absolute inset-y-0 flex", shown === "leading" ? "start-0 justify-start" : "end-0 justify-end", style === "android" && "w-full")}
          data-testid={`chat-swipe-${shown}`}
        >
          {sides[shown].map((id) => {
            const action = chatAction(conversation, id);
            const Icon = chatActionIcon(action);
            if (style === "android") {
              // Material: not a button; letting go takes the action.
              return (
                <div
                  key={id}
                  className={cn("flex w-full items-center gap-2 px-6 text-sm font-medium", SWIPE_COLOUR[id], shown === "leading" ? "justify-start" : "justify-end")}
                  data-testid={`chat-swipe-${id}`}
                >
                  <Icon className="h-5 w-5" aria-hidden />
                  {action.shortLabel}
                </div>
              );
            }
            return (
              <button
                key={id}
                type="button"
                data-testid={`chat-swipe-${id}`}
                tabIndex={revealed ? 0 : -1}
                style={{ width: REVEAL_BUTTON_WIDTH }}
                onClick={() => {
                  gestures.close();
                  onAction(id);
                }}
                className={cn("flex h-full flex-col items-center justify-center gap-1 text-[12px] font-medium outline-none focus-visible:brightness-110", SWIPE_COLOUR[id])}
              >
                <Icon className="h-5 w-5" aria-hidden />
                {action.shortLabel}
              </button>
            );
          })}
        </div>
      )}
      <div
        className={cn(
          "relative flex touch-pan-y select-none items-center bg-up-pane [-webkit-touch-callout:none]",
          !dragging && "transition-transform duration-200 ease-out",
        )}
        style={offset !== 0 ? { transform: `translateX(${rightToLeft() ? -offset : offset}px)` } : undefined}
        data-testid="chat-row-surface"
        {...gestures.handlers}
      >
        {children}
      </div>
    </div>
  );
}
