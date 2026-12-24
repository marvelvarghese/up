/**
 * Forward messages to other chats, and copy several as text (up-actions AC-3).
 *
 * A forward is a new, ordinary message in the chat it goes to, encrypted for
 * that chat's devices like any other, with `forwarded: true`. It carries the
 * original's text and, for a photo, file or voice note, the original's
 * attachment reference (id, key, digest): the recipients fetch the same
 * ciphertext, so nothing is uploaded again. It does not say who wrote the
 * original, and does not carry its reply quote or reactions.
 */
import { locale as deviceLocale } from "../../i18n";
import type { AttachmentRef } from "../attachments";
import type { StoredMessage } from "../message-store";
import type { Messenger } from "../messenger";

/** A chat to forward to: one that exists, or a person (their direct chat is opened if needed). */
export type ForwardTarget = { conversationId: string } | { userId: string };

/** Messages that can be copied as text: the ones that still say something. */
export function canCopy(message: StoredMessage): boolean {
  return message.kind === "text" && !message.deletedBy && Boolean(message.body);
}

/**
 * Messages that can be passed on. One's own photo or file that has not left
 * yet is not among them: until it is uploaded (up-media MD-1) its reference
 * names nothing on the server, and a forward would carry that.
 */
export function canForward(message: StoredMessage): boolean {
  // A poll belongs to the chat it was asked in: its votes would not follow it.
  if (!canCopy(message) || message.poll) return false;
  const waiting = message.status === "pending" || message.status === "failed" || message.status === "blocked";
  return !(message.attachment && message.mine && waiting);
}

/** The reference without its place in an album (up-media MD-1): a forward stands on its own. */
function standalone(attachment: AttachmentRef): AttachmentRef {
  const copy = { ...attachment };
  delete copy.album;
  return copy;
}

/**
 * Send each message, oldest first, to each target. Resolves to how many were
 * sent and which targets could not be opened.
 */
export async function forwardMessages(
  messenger: Pick<Messenger, "sendText" | "openDirect" | "store">,
  messages: readonly StoredMessage[],
  targets: readonly ForwardTarget[],
): Promise<{ sent: number; failed: ForwardTarget[] }> {
  // As they are stored now: a photo's reference changes when its upload finishes (up-media MD-1).
  const current = await Promise.all(messages.map(async (message) => (await messenger.store.message(message.id)) ?? message));
  const items = current.filter(canForward);
  let sent = 0;
  const failed: ForwardTarget[] = [];
  for (const target of targets) {
    try {
      const conversationId = "conversationId" in target ? target.conversationId : (await messenger.openDirect(target.userId)).id;
      for (const message of items) {
        await messenger.sendText(conversationId, message.body ?? "", {
          ...(message.attachment ? { attachment: standalone(message.attachment) } : {}),
          // A place or a contact card is forwarded as what it is, not only as its text.
          extras: { ...(message.location ? { location: message.location } : {}), ...(message.contact ? { contact: message.contact } : {}), forwarded: true },
        });
        sent++;
      }
    } catch {
      failed.push(target);
    }
  }
  return { sent, failed };
}

/**
 * Several messages as text for the clipboard. One message is its text alone;
 * more are one line each, "[23/12/2026, 10:42] Asha Rao: text".
 */
export function messagesAsText(messages: readonly StoredMessage[], nameOf: (userId: string) => string, locale: string = deviceLocale()): string {
  const items = messages.filter(canCopy);
  if (items.length === 1) return items[0]!.body ?? "";
  return items
    .map((message) => {
      const at = new Date(message.sentAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
      return `[${at}] ${nameOf(message.senderUserId)}: ${message.body ?? ""}`;
    })
    .join("\n");
}
