/**
 * Reporting a person or a message to the workspace's owners (up-safety SF-2).
 *
 * The server holds no message content, so a report carries only what the
 * reporter chooses to send from this device: a reason, a note, and the
 * messages they tick. Those messages leave end-to-end encryption here, on the
 * reporter's say-so; the dialog shows exactly what will be sent before it is.
 * This file picks which messages can be offered and shapes them; nothing in
 * it sends anything.
 */

import { t } from "../../i18n";
import { REPORT_LIMITS, type ReportReason, type ReportedMessage } from "@saas/contracts/messaging";
import type { StoredMessage } from "../message-store";

export const REPORT_REASON_CHOICES: readonly { id: ReportReason; label: string }[] = [
  { id: "spam", get label() { return t("reports.spamOrAScam"); } },
  { id: "harassment", get label() { return t("reports.harassmentOrThreats"); } },
  { id: "illegal", get label() { return t("reports.somethingIllegal"); } },
  { id: "other", get label() { return t("reports.somethingElse"); } },
];

export function reportReasonLabel(reason: ReportReason): string {
  return REPORT_REASON_CHOICES.find((choice) => choice.id === reason)?.label ?? t("reports.somethingElse");
}

/** How many of a person's latest messages are offered when the report starts from their contact info. */
export const RECENT_OFFERED = 5;

/**
 * What of a message a report would send, or null if it cannot be attached.
 *
 * Only something a person wrote: a text, a caption (or the label of a photo,
 * file or voice note sent without one), or a poll, as its question and
 * options in plain text. Not a notice (a call, a change to a group or its
 * settings, disappearing messages, a security code), which nobody wrote; not
 * a message deleted for everyone, which this device no longer has; not what
 * could not be decrypted.
 */
function reportableText(message: StoredMessage): string | null {
  if (message.kind !== "text" || message.mine || message.deletedBy) return null;
  const text = (message.body ?? "").trim();
  return text.length > 0 ? text : null;
}

/**
 * The messages a report about `reportedUserId` can offer, oldest first, out
 * of `messages` (one conversation's, any order).
 *
 * Started from a message (`anchorId`): that message and up to nine before it
 * from the same person. Started from contact info: their latest five. Only
 * that person's own messages are ever offered: a report does not disclose
 * what anyone else wrote, the reporter included.
 */
export function offeredMessages(messages: readonly StoredMessage[], reportedUserId: string, anchorId: string | null): StoredMessage[] {
  const theirs = messages
    .filter((message) => message.senderUserId === reportedUserId && reportableText(message) !== null)
    .sort((a, b) => (a.sortAt < b.sortAt ? -1 : a.sortAt > b.sortAt ? 1 : 0));
  if (anchorId === null) return theirs.slice(-RECENT_OFFERED);
  const at = theirs.findIndex((message) => message.id === anchorId);
  if (at < 0) return [];
  return theirs.slice(Math.max(0, at + 1 - REPORT_LIMITS.evidenceMax), at + 1);
}

/** A message as the report carries it. Text past the limit is cut, and ends with a mark that says so. */
export function asReportedMessage(message: StoredMessage): ReportedMessage {
  const text = reportableText(message) ?? "";
  const mark = " […]";
  return {
    senderUserId: message.senderUserId,
    sentAt: message.sentAt,
    text: text.length > REPORT_LIMITS.evidenceTextMax ? text.slice(0, REPORT_LIMITS.evidenceTextMax - mark.length) + mark : text,
  };
}

/** The request body for the chosen messages, in the order they were sent. */
export function buildReport(input: {
  reportedUserId: string;
  reason: ReportReason;
  note: string;
  offered: readonly StoredMessage[];
  chosenIds: ReadonlySet<string>;
}): { reportedUserId: string; reason: ReportReason; note?: string; messages?: ReportedMessage[] } {
  const note = input.note.trim().slice(0, REPORT_LIMITS.noteMax);
  const messages = input.offered
    .filter((message) => input.chosenIds.has(message.id))
    .slice(-REPORT_LIMITS.evidenceMax)
    .map(asReportedMessage);
  return {
    reportedUserId: input.reportedUserId,
    reason: input.reason,
    ...(note ? { note } : {}),
    ...(messages.length > 0 ? { messages } : {}),
  };
}
