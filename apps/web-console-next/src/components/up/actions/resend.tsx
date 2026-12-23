"use client";

/**
 * Under a message that would not open: ask its sender to send it again
 * (up-actions AC-9). lib/up/actions/resend.ts does the asking.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import { RotateCw } from "lucide-react";
import { askToSendAgain, canAskAgain } from "@/lib/up/actions/resend";
import type { StoredMessage } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";

export function AskAgain({ message, conversationId, canAsk }: { message: StoredMessage; conversationId: string; canAsk: boolean }) {
  const { messenger } = useMessenger();
  const [limited, setLimited] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  if (message.kind !== "undecryptable") return null;
  if (message.resendRequestedAt) {
    return (
      <p className="mt-1 text-xs text-muted-foreground" data-testid="resend-asked" role="status">
        {t("resend.askedToSendAgain")}
      </p>
    );
  }
  if (!messenger || !canAsk || !canAskAgain(message)) return null;
  return (
    <>
      <button
        type="button"
        data-testid="resend-ask"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setLimited(false);
          void askToSendAgain(messenger.actions, conversationId, message.id)
            .then((outcome) => setLimited(outcome === "limited"))
            .catch(() => undefined)
            .finally(() => setBusy(false));
        }}
        className="mt-1 inline-flex min-h-9 items-center gap-1 rounded-md text-xs font-medium not-italic text-up-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <RotateCw className="h-3.5 w-3.5" aria-hidden />
        {t("resend.askToSendAgain")}
      </button>
      {limited && (
        <p className="text-xs not-italic text-muted-foreground" data-testid="resend-limited" role="status">
          {t("resend.youHaveAskedSeveralTimesIn")}
        </p>
      )}
    </>
  );
}
