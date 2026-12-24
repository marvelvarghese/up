"use client";

/**
 * Selecting messages in a thread (up-actions AC-3): the mode, the bar that
 * acts on what is selected (forward, copy, delete for me), and the row that
 * a tap toggles. The thread wraps itself in `SelectionProvider`; a bubble's
 * menu enters the mode through `useSelection`.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import { Check, Copy, Forward, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/cn";
import { canCopy, canForward, messagesAsText } from "@/lib/up/actions/forward";
import type { StoredMessage } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";
import { ForwardDialog } from "./forward-dialog";

interface Selection {
  /** In selection mode. */
  selecting: boolean;
  isSelected(id: string): boolean;
  toggle(id: string): void;
  /** Enter selection mode with one message selected. */
  start(id: string): void;
  clear(): void;
  /** Open the chat picker for these messages. */
  forward(messages: StoredMessage[]): void;
}

const Ctx = React.createContext<Selection | null>(null);

/** Null outside a thread (a bubble drawn elsewhere has no selection). */
export function useSelection(): Selection | null {
  return React.useContext(Ctx);
}

/** Messages a tap can select: bubbles, not notices. */
export function isSelectable(message: StoredMessage): boolean {
  return message.kind === "text" || message.kind === "undecryptable";
}

export function SelectionProvider({
  conversationId,
  messages,
  nameOf,
  children,
}: {
  conversationId: string;
  /** The thread as loaded, oldest first: what is selected is acted on in this order. */
  messages: StoredMessage[];
  nameOf: (userId: string) => string;
  children: React.ReactNode;
}) {
  const { messenger } = useMessenger();
  const [ids, setIds] = React.useState<ReadonlySet<string> | null>(null);
  const [forwarding, setForwarding] = React.useState<StoredMessage[] | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  // Another chat: nothing carries over.
  React.useEffect(() => {
    setIds(null);
    setForwarding(null);
    setConfirmDelete(false);
  }, [conversationId]);

  // A selected album bubble (up-media MD-1) stands for every photo in it.
  const selected = React.useMemo(() => {
    if (!ids) return [];
    const albums = new Set<string>();
    for (const message of messages) {
      if (ids.has(message.id) && message.attachment?.album) albums.add(`${message.senderUserId}:${message.attachment.album.id}`);
    }
    return messages.filter(
      (message) => ids.has(message.id) || (message.attachment?.album !== undefined && albums.has(`${message.senderUserId}:${message.attachment.album.id}`)),
    );
  }, [ids, messages]);
  // Messages that went away while selected (deleted, expired) drop out; an empty selection ends the mode.
  React.useEffect(() => {
    if (ids && ids.size > 0 && selected.length === 0) setIds(null);
  }, [ids, selected.length]);

  const value = React.useMemo<Selection>(
    () => ({
      selecting: ids !== null,
      isSelected: (id) => ids?.has(id) ?? false,
      toggle: (id) =>
        setIds((current) => {
          const next = new Set(current ?? []);
          if (!next.delete(id)) next.add(id);
          return next.size === 0 ? null : next;
        }),
      start: (id) => setIds(new Set([id])),
      clear: () => setIds(null),
      forward: (list) => setForwarding(list),
    }),
    [ids],
  );

  const forwardable = selected.filter(canForward);
  const copy = () => {
    void navigator.clipboard?.writeText(messagesAsText(selected, nameOf)).catch(() => undefined);
    setIds(null);
  };
  const deleteForMe = async () => {
    if (messenger) for (const message of selected) await messenger.deleteForMe(conversationId, message.id).catch(() => undefined);
    setConfirmDelete(false);
    setIds(null);
  };

  return (
    <Ctx.Provider value={value}>
      {ids !== null && (
        <div
          className="flex h-12 shrink-0 items-center gap-1 border-b bg-up-pane px-2 text-sm wide:px-4"
          role="toolbar"
          aria-label={t("selection.selectedMessages")}
          data-testid="selection-bar"
        >
          <BarButton label={t("selection.cancelSelection")} testid="selection-cancel" onClick={() => setIds(null)}>
            <X className="h-5 w-5" />
          </BarButton>
          <p className="min-w-0 flex-1 truncate font-medium" data-testid="selection-count" aria-live="polite">
            {t("selection.selected", { count: selected.length })}
          </p>
          <BarButton label={t("common.copy")} testid="selection-copy" disabled={!selected.some(canCopy)} onClick={copy}>
            <Copy className="h-5 w-5" />
          </BarButton>
          <BarButton label={t("selection.forward")} testid="selection-forward" disabled={forwardable.length === 0} onClick={() => setForwarding(forwardable)}>
            <Forward className="h-5 w-5" />
          </BarButton>
          <BarButton label={t("selection.deleteForMe")} testid="selection-delete" disabled={selected.length === 0} onClick={() => setConfirmDelete(true)}>
            <Trash2 className="h-5 w-5" />
          </BarButton>
        </div>
      )}
      {children}
      {forwarding && (
        <ForwardDialog
          messages={forwarding}
          excludeConversationId={null}
          onClose={(sent) => {
            setForwarding(null);
            if (sent) setIds(null);
          }}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirmDelete(false)}
          title={t("selection.deleteMessagesForYou", { count: selected.length })}
          description={t("selection.theyAreRemovedFromThisDevice")}
          confirmLabel={t("selection.deleteForMe")}
          onConfirm={deleteForMe}
        />
      )}
    </Ctx.Provider>
  );
}

function BarButton({
  label,
  testid,
  disabled,
  onClick,
  children,
}: {
  label: string;
  testid: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testid}
      disabled={disabled}
      onClick={onClick}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 wide:h-9 wide:w-9"
    >
      {children}
    </button>
  );
}

/**
 * A thread row. In selection mode a tap anywhere on it toggles its message
 * (and nothing inside it reacts: no menu, no link, no lightbox), and a tick
 * shows at its start.
 */
export function SelectableRow({
  message,
  className,
  children,
}: {
  message: StoredMessage;
  className?: string;
  children: React.ReactNode;
}) {
  const selection = useSelection();
  const active = Boolean(selection?.selecting) && isSelectable(message);
  const selected = active && selection!.isSelected(message.id);
  const toggle = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    selection!.toggle(message.id);
  };
  return (
    <li
      className={cn(className, active && "relative cursor-pointer rounded-md ps-8", selected && "bg-up-accent/15")}
      data-testid="message-row"
      data-selected={active ? (selected ? "true" : "false") : undefined}
      {...(active
        ? {
            role: "checkbox",
            "aria-checked": selected,
            tabIndex: 0,
            onClickCapture: toggle,
            onContextMenuCapture: toggle,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key === " " || event.key === "Enter") toggle(event);
              if (event.key === "Escape") selection!.clear();
            },
          }
        : {})}
    >
      {active && (
        <span
          aria-hidden
          className={cn(
            "absolute start-1 top-1/2 z-10 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full border",
            selected ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/50 bg-up-pane",
          )}
        >
          {selected && <Check className="h-3.5 w-3.5" />}
        </span>
      )}
      {children}
    </li>
  );
}
