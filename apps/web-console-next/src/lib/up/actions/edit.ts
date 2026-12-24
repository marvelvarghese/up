/**
 * Edit a sent message (up-actions AC-1).
 *
 * The sender, within 24 hours, text only. The corrected text replaces the
 * old one on every device that gets the `edit` payload; earlier versions are
 * not kept. A device applies an edit only when
 *   - the message it names is here, in this conversation, and is a text
 *     message without an attachment;
 *   - it comes from the member who sent that message;
 *   - the server took it no later than 24 hours (and a few minutes' grace)
 *     after it took the message;
 *   - it is newer, by the sender's own clock, than the edit applied last (so
 *     the same edit arriving again, or an older one arriving after a newer
 *     one, changes nothing).
 * Anything else is acked and changes nothing.
 */
import { lastWords } from "../last-words";
import { t } from "../../i18n";
import { previewOf, type ConversationRecord, type StoredMessage } from "../message-store";
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { unchanged } from "./host";
import type { EditPayload } from "./wire";

/** How long after sending a message its sender may correct it. */
export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Room for the time an edit made at the last minute takes to reach the server. */
export const EDIT_GRACE_MS = 5 * 60 * 1000;
const MAX_TEXT_LENGTH = 16_000;
const MAX_REPLY_EXCERPT_LENGTH = 160;

/** Whether this device's member may edit the message now (the menu shows "Edit" then). */
export function canEdit(message: StoredMessage, now: number): boolean {
  if (!message.mine || message.kind !== "text" || message.attachment || message.deletedBy || message.poll || message.location || message.contact) return false;
  if (message.status === "blocked") return false;
  return now - Date.parse(message.sentAt) <= EDIT_WINDOW_MS;
}

/**
 * The replies that quote a message, with their quote set to its new text.
 * Replies are always newer than what they quote, so only the thread after it
 * is read.
 */
export async function requote(host: ActionHost, target: StoredMessage, excerpt: string): Promise<StoredMessage[]> {
  const out: StoredMessage[] = [];
  const floor = `${target.sortAt}|`;
  let before: string | null = null;
  for (;;) {
    const page = await host.store.page(target.conversationId, before, 200);
    for (const message of page) {
      if (message.replyTo?.messageId === target.id && message.replyTo.excerpt !== excerpt) {
        out.push({ ...message, replyTo: { ...message.replyTo, excerpt } });
      }
    }
    const first = page[0];
    if (page.length < 200 || !first) break;
    before = `${first.sortAt}|${first.id}`;
    if (before < floor) break;
  }
  return out;
}

/** An edit replaces the text, so where its mentions were no longer holds (AC-6): the names stay as plain text. */
function withoutMentions(message: StoredMessage): StoredMessage {
  const next = { ...message };
  delete next.mentions;
  delete next.mentionSpans;
  return next;
}

function withPreview(conversation: ConversationRecord, message: StoredMessage): ConversationRecord {
  if (conversation.last?.id !== message.id) return conversation;
  return { ...conversation, last: { ...conversation.last, preview: previewOf(message, () => ""), ...lastWords(message) } };
}

/**
 * Correct the text of a message this member sent. Resolves to the message as
 * it now stands, or null when nothing changed (the same text).
 * Throws with a sentence for the member when it cannot be edited.
 */
export async function editMessage(host: ActionHost, conversationId: string, messageId: string, text: string): Promise<StoredMessage | null> {
  const body = text.trim();
  if (!body) throw new Error(t("actions.aMessageNeedsSomeText"));
  if (body.length > MAX_TEXT_LENGTH) throw new Error(t("actions.thatMessageIsTooLong"));
  const changed = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    const message = await host.store.message(messageId);
    if (!conversation || !message || message.conversationId !== conversationId) throw new Error(t("actions.thatMessageIsNoLongerHere"));
    if (conversation.left) throw new Error(t("actions.youAreNoLongerAMember"));
    const nowMs = host.now();
    if (!canEdit(message, nowMs)) throw new Error(t("actions.aMessageCanBeEditedFor"));
    if (message.body === body) return null;
    const now = new Date(nowMs).toISOString();
    // A message that never left (failed) is simply corrected: "Try again" sends the new text.
    const neverSent = message.status === "failed";
    const id = host.newId();
    const next: StoredMessage = withoutMentions({ ...message, body, ...(neverSent ? {} : { editedAt: now }) });
    const replies = await requote(host, message, body.slice(0, MAX_REPLY_EXCERPT_LENGTH));
    const payload: EditPayload = { v: 1, kind: "edit", id, conversationId, sentAt: now, targetId: messageId, body };
    await host.store.commit({
      messages: [next, ...replies],
      conversations: [withPreview(conversation, next)],
      ...(neverSent ? {} : { outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }] }),
    });
    return [next, ...replies];
  });
  if (!changed) return null;
  host.emit({ type: "messages", conversationId, messages: changed });
  host.emit({ type: "conversations" });
  host.pump();
  return changed[0]!;
}

/** An `edit` payload arrived. */
export async function receiveEdit(host: ActionHost, payload: EditPayload, received: ReceivedAction): Promise<ActionOutcome> {
  const { envelope, conversation } = received;
  const target = await host.store.message(payload.targetId);
  if (!target || target.conversationId !== conversation.id) return unchanged(received);
  if (target.kind !== "text" || target.attachment || target.deletedBy || target.poll || target.location || target.contact) return unchanged(received);
  // Only the member who sent a message can correct it (their other devices included).
  if (target.senderUserId !== envelope.senderUserId) return unchanged(received);
  if (target.editedAt && Date.parse(payload.sentAt) <= Date.parse(target.editedAt)) return unchanged(received);
  if (Date.parse(envelope.receivedAt) - Date.parse(target.sortAt) > EDIT_WINDOW_MS + EDIT_GRACE_MS) return unchanged(received);
  const next: StoredMessage = withoutMentions({ ...target, body: payload.body, editedAt: payload.sentAt });
  const replies = await requote(host, target, payload.body.slice(0, MAX_REPLY_EXCERPT_LENGTH));
  return { conversation: withPreview(conversation, next), messages: [next, ...replies] };
}
