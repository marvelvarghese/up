"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { canEdit } from "@/lib/up/actions/edit";
import { pathSegments } from "@/lib/up/flow/offline-shell";
import {
  REPEATING,
  SHORTCUTS,
  comboKeys,
  comboText,
  isAppleKeyboard,
  matchShortcut,
  onShortcut,
  runShortcut,
  type ShortcutId,
} from "@/lib/up/flow/shortcuts";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import type { ConversationRecord, StoredMessage } from "@/lib/up/message-store";
import { personName } from "@/lib/up/people";
import { chatPath, shellView } from "@/lib/up/routes";
import { visibleConversations } from "@/lib/up/thread-layout";
import { EditMessageDialog } from "../actions/edit-message";
import { useConversations, useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";
import { useChatActionHost } from "./chat-row-actions";

/** Answer a shortcut while this component is on screen. Return false from the handler to pass it on. */
export function useShortcut(id: ShortcutId, handler: () => boolean | void, enabled = true): void {
  const latest = React.useRef(handler);
  latest.current = handler;
  React.useEffect(() => {
    if (!enabled) return;
    return onShortcut(id, () => latest.current());
  }, [id, enabled]);
}

/** Marks the message box, so that ↑ in it, empty, can mean "edit my last message". */
export const COMPOSER_FIELD = { "data-shortcut-field": "composer" } as const;

function focusContext(target: EventTarget | null): { editable: boolean; emptyComposer: boolean; typing: boolean } {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return { editable: false, emptyComposer: false, typing: false };
  const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
  const editable = field || element instanceof HTMLSelectElement || element.isContentEditable;
  const text = field ? element.value : element.isContentEditable ? (element.textContent ?? "") : "";
  return {
    editable,
    emptyComposer: field && element.dataset.shortcutField === "composer" && text === "",
    typing: editable && text !== "",
  };
}

const chatIdOf = (conversation: ConversationRecord) =>
  conversation.kind === "direct" ? (conversation.peerUserId ?? conversation.id) : conversation.id;

/**
 * Listens for the keys (up-flow FL-8) and answers the shortcuts that belong
 * to no one screen: the next and previous chat, muting and archiving the
 * open chat, editing the last message, and the list of shortcuts itself.
 * The chat list and the open chat answer theirs with `useShortcut`.
 */
export function ShortcutsHost({ orgSlug }: { orgSlug: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const { org, user } = useWorkspace();
  const { messenger } = useMessenger();
  const conversations = useConversations();
  const people = usePeople(org.id);
  const [listOpen, setListOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<StoredMessage | null>(null);

  const view = shellView(orgSlug, pathSegments(pathname ?? "", orgSlug));
  const openChatId = view.detail.kind === "chat" ? view.detail.chatId : null;
  const open =
    (openChatId &&
      conversations?.find((candidate) =>
        openChatId.startsWith("cnv_") ? candidate.id === openChatId : candidate.kind === "direct" && candidate.peerUserId === openChatId,
      )) ||
    null;

  const nameOf = React.useCallback(
    (conversation: ConversationRecord) => {
      if (conversation.kind === "group") return conversation.groupName || "";
      const person = people.data?.people.find((candidate) => candidate.userId === conversation.peerUserId);
      return person ? personName(person) : "";
    },
    [people.data],
  );
  const actions = useChatActionHost({ conversations: conversations ?? [], nameOf });

  React.useEffect(() => {
    const apple = isAppleKeyboard();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const id = matchShortcut(event, { apple, ...focusContext(event.target) });
      if (!id) return;
      // Escape is left to whatever is open (a dialog, a menu, the search): it is only passed on here.
      if (id === "close") {
        runShortcut(id);
        return;
      }
      if (event.repeat && !REPEATING.has(id)) {
        event.preventDefault();
        return;
      }
      if (runShortcut(id)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const step = (by: 1 | -1) => {
    const rows = visibleConversations(conversations ?? [], { filter: "all", query: "", activeId: open?.id ?? null, nameOf });
    if (rows.length === 0) return false;
    const at = open ? rows.findIndex((row) => row.id === open.id) : -1;
    // From no chat, "next" is the first and "previous" the last; at either end it stays there.
    const next = at < 0 ? (by === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + by));
    if (next !== at) router.push(chatPath(org.slug, chatIdOf(rows[next]!)));
    return true;
  };
  useShortcut("nextChat", () => step(1));
  useShortcut("previousChat", () => step(-1));
  useShortcut("muteChat", () => (open ? actions.act(open, "mute") : false));
  useShortcut("archiveChat", () => (open ? actions.act(open, "archive") : false));
  useShortcut("showShortcuts", () => setListOpen(true));
  useShortcut("editLast", () => {
    if (!open || !messenger) return false;
    const conversationId = open.id;
    // The member's own newest message, if it can still be edited.
    void messenger.store.page(conversationId, null, 30).then((page) => {
      const mine = [...page].reverse().find((message) => message.mine && message.kind === "text" && !message.deletedBy);
      if (mine && mine.senderUserId === user.id && canEdit(mine, Date.now())) setEditing(mine);
    });
    return true;
  });

  return (
    <>
      {actions.host}
      {editing && <EditMessageDialog message={editing} conversationId={editing.conversationId} onClose={() => setEditing(null)} />}
      <Dialog open={listOpen} onOpenChange={setListOpen}>
        <DialogContent className="max-w-md gap-3" data-testid="shortcuts-dialog">
          <DialogHeader>
            <DialogTitle>{FLOW_STRINGS.shortcutsTitle}</DialogTitle>
            <DialogDescription>{FLOW_STRINGS.shortcutsBody}</DialogDescription>
          </DialogHeader>
          <ShortcutsList />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Every shortcut and its keys, from the one registry: the `?` dialog and Settings → Keyboard shortcuts. */
export function ShortcutsList() {
  // The keyboard is known only in the browser: Ctrl until then, so the server and the first paint agree.
  const [apple, setApple] = React.useState(false);
  React.useEffect(() => setApple(isAppleKeyboard()), []);
  return (
    <dl className="divide-y divide-foreground/[0.08]" data-testid="shortcuts-list">
      {SHORTCUTS.map((shortcut) => (
        <div key={shortcut.id} className="flex min-h-11 items-center justify-between gap-4 py-2" data-testid={`shortcut-${shortcut.id}`}>
          <dt className="min-w-0 text-sm text-foreground">{shortcut.label}</dt>
          <dd className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
            {shortcut.combos.map((combo, index) => (
              <React.Fragment key={comboText(combo, apple)}>
                {index > 0 && <span>{FLOW_STRINGS.shortcutsOr}</span>}
                <span className="flex items-center gap-1" aria-label={comboText(combo, apple)} data-testid="shortcut-keys">
                  {comboKeys(combo, apple).map((key) => (
                    <kbd key={key} aria-hidden className="min-w-6 rounded-md border bg-up-row px-1.5 py-0.5 text-center font-sans text-[12px] text-foreground">
                      {key}
                    </kbd>
                  ))}
                </span>
              </React.Fragment>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}
