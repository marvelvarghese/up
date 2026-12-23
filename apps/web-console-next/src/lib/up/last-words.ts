/**
 * What the chat list needs to word a chat's last message when it is drawn
 * (up-reach RC-1), for a message whose preview Up writes: a notice, an
 * attachment. Stored with the message's kind on `LastMessage`, so the row is
 * in the reader's language and with people's current names, whatever the
 * language was when it arrived. Records from before RC-1 have only their
 * `preview`, and keep it.
 */
import { t } from "../i18n";
import type { LastMessage, StoredMessage } from "./message-store";
import { formatDuration, type AttachmentRef } from "./attachments";

export type LastWords = Pick<StoredMessage, "groupEvent" | "groupEventName" | "subjectUserId" | "disappearingSeconds" | "body"> & {
  attachment?: Pick<AttachmentRef, "kind" | "name" | "durationMs" | "video">;
};

export function lastWords(message: StoredMessage): { words?: LastWords } {
  if (message.deletedBy) return {};
  if (message.kind === "text") {
    if (!message.attachment) return {};
    const { kind, name, durationMs, video } = message.attachment;
    return {
      words: {
        ...(message.body ? { body: message.body.slice(0, 160) } : {}),
        attachment: { kind, ...(name ? { name } : {}), ...(durationMs ? { durationMs } : {}), ...(video ? { video } : {}) },
      },
    };
  }
  const { groupEvent, groupEventName, subjectUserId, disappearingSeconds, body } = message;
  return {
    words: {
      ...(groupEvent ? { groupEvent } : {}),
      ...(groupEventName ? { groupEventName } : {}),
      ...(subjectUserId ? { subjectUserId } : {}),
      ...(disappearingSeconds !== undefined ? { disappearingSeconds } : {}),
      ...(body ? { body } : {}),
    },
  };
}

/** The message a row words: `null` when its stored `preview` is what there is. */
export function wordedLast(last: LastMessage): StoredMessage | null {
  if (!last.words) return null;
  const { attachment, ...words } = last.words;
  return {
    id: last.id,
    conversationId: "",
    sortAt: last.at,
    sentAt: last.at,
    kind: last.kind,
    mine: last.mine,
    senderUserId: last.senderUserId ?? "",
    ...words,
    // Only what `previewOf` reads of it is here.
    ...(attachment ? { attachment: attachment as AttachmentRef } : {}),
  };
}

/** What a message with an attachment is called, in the reader's language. The wire has `attachmentLabel`, which is always English. */
export function attachmentText(ref: Pick<AttachmentRef, "kind" | "name" | "durationMs" | "video">): string {
  if (ref.kind === "image") return `📷 ${t("common.photo")}`;
  if (ref.kind === "file" && ref.video) {
    return `🎥 ${t("common.video")}${ref.video.durationMs ? ` (${formatDuration(ref.video.durationMs)})` : ""}`;
  }
  if (ref.kind === "voice") return `🎤 ${t("voice.name")}${ref.durationMs ? ` (${formatDuration(ref.durationMs)})` : ""}`;
  return `📄 ${ref.name ?? t("common.file")}`;
}

/** A reply's excerpt of an attachment with no caption is its label from the wire, in English: shown in the reader's language. */
export function quoteText(excerpt: string): string {
  const label = /^(📷 Photo|🎥 Video|🎤 Voice message)( \(\d+:\d\d\))?$/u.exec(excerpt);
  if (!label) return excerpt;
  const name = label[1] === "📷 Photo" ? t("common.photo") : label[1] === "🎥 Video" ? t("common.video") : t("voice.name");
  return `${label[1]!.split(" ")[0]} ${name}${label[2] ?? ""}`;
}

/** How long messages stay, as the timer's setting and its notice say it. */
export function formatDisappearingDuration(seconds: number): string {
  if (seconds <= 0) return t("common.off");
  if (seconds < 60) return t("messenger.seconds", { seconds });
  if (seconds < 3600) return t("messenger.minutes", { count: Math.round(seconds / 60) });
  if (seconds < 86_400) return t("messenger.hours", { count: Math.round(seconds / 3600) });
  return t("messenger.days", { count: Math.round(seconds / 86_400) });
}

/** "Asha turned on disappearing messages (24 hours)". A notice from before RC-1 carries its sentence instead. */
export function disappearingNotice(
  message: Pick<StoredMessage, "disappearingSeconds" | "body" | "mine" | "senderUserId">,
  nameOf: (userId: string) => string,
): string {
  const seconds = message.disappearingSeconds;
  if (seconds === undefined) return message.body ?? t("conversation.disappearingMessagesUpdated");
  const duration = formatDisappearingDuration(seconds);
  if (message.mine) return seconds > 0 ? t("messenger.youTurnedOnDisappearing", { duration }) : t("messenger.youTurnedOffDisappearing");
  const name = nameOf(message.senderUserId);
  return seconds > 0 ? t("messenger.turnedOnDisappearingMessages", { name, duration }) : t("messenger.turnedOffDisappearingMessages", { name });
}
