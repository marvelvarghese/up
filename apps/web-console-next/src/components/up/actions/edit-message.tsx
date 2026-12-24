"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { editMessage } from "@/lib/up/actions/edit";
import type { StoredMessage } from "@/lib/up/message-store";
import { MAX_TEXT_LENGTH } from "@/lib/up/wire";
import { useMessenger } from "../messenger-provider";

/** Correct the text of a message you sent (up-actions AC-1). */
export function EditMessageDialog({
  message,
  conversationId,
  onClose,
}: {
  message: StoredMessage;
  conversationId: string;
  onClose: () => void;
}) {
  const { messenger } = useMessenger();
  const original = message.body ?? "";
  const [text, setText] = React.useState(original);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const value = text.trim();
  const canSave = Boolean(messenger) && !saving && value !== "" && value !== original;

  const save = async () => {
    if (!messenger || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      await editMessage(messenger.actions, conversationId, message.id, value);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("editMessage.theMessageCouldNotBeEdited"));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="edit-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("editMessage.editMessage")}</DialogTitle>
          <DialogDescription>{t("editMessage.everyoneInTheChatSeesThe")}</DialogDescription>
        </DialogHeader>
        <textarea
          value={text}
          dir={text ? "auto" : undefined}
          rows={4}
          maxLength={MAX_TEXT_LENGTH}
          autoFocus
          aria-label={t("editMessage.messageText")}
          data-testid="edit-input"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void save();
            }
          }}
          className="max-h-[40dvh] min-h-24 w-full resize-none rounded-xl border border-transparent bg-up-row px-3 py-2.5 text-[16px] leading-5 outline-none focus-visible:border-up-accent wide:text-[14.5px]"
        />
        {error && (
          <p role="alert" className="px-1 text-xs text-destructive" data-testid="edit-error">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onClose} data-testid="edit-cancel">
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={!canSave} data-testid="edit-save">
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
