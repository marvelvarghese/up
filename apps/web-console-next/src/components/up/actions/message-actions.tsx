"use client";

/**
 * What a bubble can do to its message beyond reply, copy and delete for me
 * (up-actions): the extra menu items, the dialogs they open, and the marks
 * they leave beside the time. conversation.tsx's bubble calls
 * `useMessageActions` and places the three parts; each action's own screen
 * lives in this folder.
 */
import * as React from "react";
import { Pencil } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { canEdit } from "@/lib/up/actions/edit";
import type { StoredMessage } from "@/lib/up/message-store";
import { EditMessageDialog } from "./edit-message";

export interface MessageActions {
  /** Items for the bubble's menu. */
  menu: React.ReactNode;
  /** Dialogs, outside the menu. */
  overlays: React.ReactNode;
  /** Marks shown before the time ("edited"). */
  meta: React.ReactNode;
  /** The same marks as text, for the invisible spacer that keeps room for them. */
  metaText: string;
}

export function useMessageActions(message: StoredMessage, conversationId: string): MessageActions {
  const [editing, setEditing] = React.useState(false);
  const edited = message.kind === "text" && Boolean(message.editedAt);
  return {
    menu: (
      <>
        {canEdit(message, Date.now()) && (
          <DropdownMenuItem data-testid="menu-edit" onSelect={() => setEditing(true)}>
            <Pencil className="h-4 w-4 opacity-70" /> Edit
          </DropdownMenuItem>
        )}
      </>
    ),
    overlays: editing ? <EditMessageDialog message={message} conversationId={conversationId} onClose={() => setEditing(false)} /> : null,
    meta: edited ? <span className="mr-0.5" data-testid="bubble-edited">edited</span> : null,
    metaText: edited ? "edited " : "",
  };
}
