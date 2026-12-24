"use client";

import * as React from "react";
import { Info, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { markGroupDescriptionSeen, setGroupDescription } from "@/lib/up/groups/state";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { MAX_GROUP_DESCRIPTION_LENGTH } from "@/lib/up/groups/wire";
import type { ConversationRecord } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";

const S = GROUP_STRINGS.description;

/** Group info: the description, and for those who may change it, the way to (up-groups GR-1). */
export function GroupDescriptionSection({ conversation, canEdit }: { conversation: ConversationRecord; canEdit: boolean }) {
  const [editing, setEditing] = React.useState(false);
  const description = conversation.groupDescription ?? "";
  if (!description && !canEdit) return null;
  return (
    <div className="mb-4 border-y bg-up-pane px-5 py-3.5" data-testid="group-description-section">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-medium text-muted-foreground">{S.heading}</h4>
        {canEdit && description && (
          <button
            type="button"
            aria-label={S.edit}
            data-testid="group-description-edit"
            onClick={() => setEditing(true)}
            className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {description ? (
        <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-sm" data-testid="group-description">
          {description}
        </p>
      ) : (
        <button
          type="button"
          data-testid="group-description-add"
          onClick={() => setEditing(true)}
          className="mt-1 text-sm font-medium text-up-accent hover:underline"
        >
          {S.add}
        </button>
      )}
      <GroupDescriptionDialog conversation={conversation} open={editing} onOpenChange={setEditing} />
    </div>
  );
}

function GroupDescriptionDialog({
  conversation,
  open,
  onOpenChange,
}: {
  conversation: ConversationRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { messenger } = useMessenger();
  const [text, setText] = React.useState(conversation.groupDescription ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setText(conversation.groupDescription ?? "");
      setError(null);
    }
    // Only when it opens: a change arriving while the member types must not replace their text.
  }, [open]);

  const save = async () => {
    if (!messenger) return;
    setBusy(true);
    setError(null);
    try {
      await setGroupDescription(messenger.groups, conversation.id, text);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : S.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-md" data-testid="group-description-dialog">
        <DialogHeader>
          <DialogTitle>{S.dialogTitle}</DialogTitle>
          <DialogDescription>{S.dialogHelp}</DialogDescription>
        </DialogHeader>
        <label className="block">
          <span className="sr-only">{S.dialogTitle}</span>
          <textarea
            value={text}
            dir={text ? "auto" : undefined}
            maxLength={MAX_GROUP_DESCRIPTION_LENGTH}
            rows={5}
            autoFocus
            placeholder={S.placeholder}
            data-testid="group-description-input"
            onChange={(event) => setText(event.target.value)}
            className="w-full resize-none rounded-lg border bg-up-row px-3 py-2 text-sm outline-none focus-visible:border-up-accent"
          />
        </label>
        <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="group-description-remaining">
          {S.remaining(MAX_GROUP_DESCRIPTION_LENGTH - text.length)}
        </p>
        {error && (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {S.cancel}
          </Button>
          <Button
            data-testid="group-description-save"
            loading={busy}
            disabled={text.trim() === (conversation.groupDescription ?? "")}
            onClick={() => void save()}
          >
            {S.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Under the group's name, the first time a member opens the chat after the
 * description is new to them (GR-1). It stays while the chat is open and is
 * not shown again until the description changes.
 */
export function GroupDescriptionBanner({ conversation }: { conversation: ConversationRecord }) {
  const { messenger } = useMessenger();
  // Decided when the chat opens: marking it seen below must not take it away from under the reader.
  const [shown, setShown] = React.useState<string | null>(null);
  const unseen = Boolean(conversation.groupDescriptionUnseen && conversation.groupDescription && !conversation.left);

  React.useEffect(() => {
    setShown(null);
  }, [conversation.id]);

  React.useEffect(() => {
    if (!unseen || !messenger) return;
    setShown(conversation.groupDescription ?? null);
    void markGroupDescriptionSeen(messenger.groups, conversation.id);
  }, [unseen, messenger, conversation.id, conversation.groupDescription]);

  if (!shown) return null;
  return (
    <div className="flex shrink-0 items-start gap-2 border-b bg-up-pane px-4 py-2 text-xs" data-testid="group-description-banner">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <p dir="auto" className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap break-words text-muted-foreground">{shown}</p>
      <button
        type="button"
        aria-label={S.dismiss}
        data-testid="group-description-banner-dismiss"
        onClick={() => setShown(null)}
        className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
