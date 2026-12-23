"use client";

import { locale, t } from "@/lib/i18n";
import * as React from "react";
import { Check, CheckCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { messageInfo, type RecipientRow } from "@/lib/up/actions/receipts";
import type { ConversationRecord, StoredMessage } from "@/lib/up/message-store";
import { personName, type Person } from "@/lib/up/people";
import { PersonAvatar } from "../avatar";
import { useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";

function at(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  const today = new Date();
  const time = date.toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === today.toDateString() ? time : `${date.toLocaleDateString(locale(), { day: "numeric", month: "short" })}, ${time}`;
}

/**
 * Message info (up-actions AC-5): for a message you sent, each recipient's
 * delivered and read time. It updates as receipts arrive.
 */
export function MessageInfoDialog({
  message,
  conversation,
  onClose,
}: {
  message: StoredMessage;
  conversation: ConversationRecord;
  onClose: () => void;
}) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const { messenger } = useMessenger();
  const info = messageInfo(message, conversation);
  const readsOn = messenger?.readReceiptsEnabled ?? true;
  const personFor = (userId: string): Person =>
    people.data?.people.find((candidate) => candidate.userId === userId) ?? { userId, displayName: null, email: null, role: "viewer", joinedAt: "" };
  const rows = [...info.rows].sort((a, b) => personName(personFor(a.userId)).localeCompare(personName(personFor(b.userId))));
  const sent = message.status !== "pending" && message.status !== "failed" && message.status !== "blocked";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="message-info">
        <DialogHeader className="px-1">
          <DialogTitle>{t("messageInfo.messageInfo")}</DialogTitle>
          <DialogDescription>
            {conversation.kind === "group"
              ? t("messageInfo.twoTicksMeanEveryoneInThe")
              : t("messageInfo.whenItReachedThemAndWhen")}
          </DialogDescription>
        </DialogHeader>
        {!sent ? (
          <p className="px-1 text-sm text-muted-foreground" data-testid="message-info-unsent">
            {t("messageInfo.thisMessageHasNotBeenSent")}
          </p>
        ) : (
          <>
            {!info.known && (
              <p className="rounded-lg bg-up-row px-3 py-2 text-xs text-muted-foreground" data-testid="message-info-legacy">
                {t("messageInfo.thisMessageWasSentBeforeUp")}
              </p>
            )}
            {!readsOn && (
              <p className="rounded-lg bg-up-row px-3 py-2 text-xs text-muted-foreground" data-testid="message-info-reads-off">
                {t("messageInfo.yourReadReceiptsAreOffSo")}
              </p>
            )}
            <ul className="scrollbar-thin -mx-1 max-h-[50dvh] overflow-y-auto" aria-label={t("messageInfo.recipients")}>
              {rows.map((row) => (
                <InfoRow key={row.userId} row={row} person={personFor(row.userId)} readsOn={readsOn} />
              ))}
              {rows.length === 0 && (
                <li className="px-3 py-6 text-center text-xs text-muted-foreground" data-testid="message-info-empty">
                  {info.known ? t("messageInfo.nobodyElseWasInThisChat") : t("messageInfo.nothingHasBeenReportedYet")}
                </li>
              )}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InfoRow({ row, person, readsOn }: { row: RecipientRow; person: Person; readsOn: boolean }) {
  const delivered = at(row.deliveredAt);
  const read = at(row.readAt);
  return (
    <li className="flex items-center gap-3 px-2.5 py-2" data-testid="message-info-row" data-user-id={row.userId}>
      <PersonAvatar person={person} size="sm" className="h-9 w-9" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {personName(person)}
          {row.left && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{t("messageInfo.leftTheGroup")}</span>}
        </p>
        <p className="flex items-center gap-1 text-xs text-muted-foreground" data-testid="message-info-delivered" data-state={delivered ? "yes" : "no"}>
          {delivered ? <CheckCheck className="h-3.5 w-3.5" aria-hidden /> : <Check className="h-3.5 w-3.5" aria-hidden />}
          {delivered ? t("messageInfo.delivered", { delivered }) : t("messageInfo.notDeliveredYet")}
        </p>
        {readsOn && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground" data-testid="message-info-read" data-state={read ? "yes" : row.readsOff ? "off" : "no"}>
            <CheckCheck className={read ? "h-3.5 w-3.5 text-up-accent" : "h-3.5 w-3.5 opacity-40"} aria-hidden />
            {read ? t("messageInfo.read", { read }) : row.readsOff ? t("messageInfo.readReceiptsOff") : t("messageInfo.notReadYet")}
          </p>
        )}
      </div>
    </li>
  );
}
