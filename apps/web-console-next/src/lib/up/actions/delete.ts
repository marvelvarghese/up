/**
 * Delete for everyone (up-actions AC-2).
 *
 * The sender may take a message back within 48 hours; an admin of a group
 * may remove any message in it at any time. The `delete` payload names the
 * message; every device that applies it keeps the message's place and sender
 * and drops everything it said: body, attachment, reactions, its own quote.
 * What is left is data (`deletedBy`, `deletedAt`); the bubble words it.
 *
 * A device applies a delete only when the message is here, in this
 * conversation, and the envelope comes from
 *   - the member who sent the message, and the server took the delete no
 *     later than 48 hours (and a few minutes' grace) after the message; or
 *   - a member this device knows as an admin of the group.
 * Anything else is acked and changes nothing.
 *
 * A message of one's own that has not reached the server is not announced as
 * deleted: its send is cancelled and it is removed.
 */
import { t } from "../../i18n";
import type { ConversationRecord, StoredMessage } from "../message-store";
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { unchanged } from "./host";
import type { DeletePayload } from "./wire";

/** How long after sending a message its sender may delete it for everyone. */
export const DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const DELETE_GRACE_MS = 5 * 60 * 1000;

const isAdmin = (conversation: ConversationRecord, userId: string): boolean =>
  conversation.kind === "group" && conversation.memberRoles?.[userId] === "admin";

/** Messages that can be deleted for everyone at all: the ones that say something. */
const deletable = (message: StoredMessage): boolean => message.kind === "text" && !message.deletedBy;

/** Whether this device's member may delete the message for everyone now (the menu offers it then). */
export function canDeleteForEveryone(message: StoredMessage, conversation: ConversationRecord | null, selfId: string, now: number): boolean {
  if (!conversation || conversation.left || !deletable(message)) return false;
  if (isAdmin(conversation, selfId)) return true;
  return message.mine && now - Date.parse(message.sentAt) <= DELETE_WINDOW_MS;
}

/** What is left of a message deleted for everyone. */
export function tombstone(message: StoredMessage, deletedBy: string, deletedAt: string): StoredMessage {
  const rest: StoredMessage = { ...message };
  delete rest.body;
  delete rest.attachment;
  delete rest.reactions;
  delete rest.replyTo;
  delete rest.quoteDeleted;
  delete rest.editedAt;
  delete rest.starredAt;
  delete rest.mentions;
  delete rest.mentionSpans;
  delete rest.poll;
  delete rest.pollVotes;
  delete rest.location;
  delete rest.contact;
  return { ...rest, deletedBy, deletedAt };
}

/**
 * Whether another message on this device still points at an attachment: a
 * forward (AC-3) reuses the original's upload, so deleting one of them must
 * not take the file from the other.
 */
async function attachmentUsedElsewhere(host: ActionHost, attachmentId: string, exceptMessageId: string): Promise<boolean> {
  for (const conversation of host.store.conversations()) {
    let before: string | null = null;
    for (;;) {
      const page = await host.store.page(conversation.id, before, 500);
      if (page.some((message) => message.attachment?.id === attachmentId && message.id !== exceptMessageId)) return true;
      const first = page[0];
      if (page.length < 500 || !first) break;
      before = `${first.sortAt}|${first.id}`;
    }
  }
  return false;
}

/** The attachment of one's own message to delete from the server with it, if nothing else here uses it. */
async function ownAttachmentToForget(host: ActionHost, message: StoredMessage): Promise<string[]> {
  if (!message.mine || !message.attachment) return [];
  return (await attachmentUsedElsewhere(host, message.attachment.id, message.id)) ? [] : [message.attachment.id];
}

/** The replies that quote a deleted message, with the quote's text gone. */
async function unquote(host: ActionHost, target: StoredMessage): Promise<StoredMessage[]> {
  const out: StoredMessage[] = [];
  const floor = `${target.sortAt}|`;
  let before: string | null = null;
  for (;;) {
    const page = await host.store.page(target.conversationId, before, 200);
    for (const message of page) {
      if (message.replyTo?.messageId === target.id && !message.quoteDeleted) {
        out.push({ ...message, replyTo: { ...message.replyTo, excerpt: "" }, quoteDeleted: true });
      }
    }
    const first = page[0];
    if (page.length < 200 || !first) break;
    before = `${first.sortAt}|${first.id}`;
    if (before < floor) break;
  }
  return out;
}

function withTombstone(conversation: ConversationRecord, message: StoredMessage): ConversationRecord {
  if (conversation.last?.id !== message.id) return conversation;
  return { ...conversation, last: { ...conversation.last, preview: "", deleted: true } };
}

/**
 * Delete a message for everyone. Resolves to "deleted" (a `delete` is on its
 * way and the bubble says so) or "cancelled" (it had not been sent: the send
 * is cancelled and the message is gone). Throws with a sentence for the
 * member when it may not be deleted.
 */
export async function deleteForEveryone(host: ActionHost, conversationId: string, messageId: string): Promise<"deleted" | "cancelled"> {
  const result = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    const message = await host.store.message(messageId);
    if (!conversation || !message || message.conversationId !== conversationId) throw new Error(t("actions.thatMessageIsNoLongerHere"));
    const nowMs = host.now();
    if (!canDeleteForEveryone(message, conversation, host.userId, nowMs)) {
      throw new Error(t("actions.aMessageCanBeDeletedFor"));
    }
    const now = new Date(nowMs).toISOString();
    const queued = host.store.outbox().find((entry) => entry.id === messageId);
    const neverLeft = message.mine && (message.status === "failed" || (queued !== undefined && queued.attempt === null && !queued.meshCarried));
    if (neverLeft) {
      // Nobody has it: cancel the send and remove it, as if it had not been written.
      let next = conversation;
      if (conversation.last?.id === messageId) {
        const previous = (await host.store.page(conversationId, null, 2)).filter((other) => other.id !== messageId).slice(-1)[0];
        next = { ...conversation, last: previous ? host.lastOf(previous) : null };
      }
      await host.store.commit({ deleteMessages: [messageId], deleteOutbox: [messageId], conversations: [next] });
      // An attachment still waiting to be uploaded (up-media MD-1) is not on the server: nothing to delete there.
      const uploaded = !(queued?.upload && !queued.upload.id);
      return { kind: "cancelled" as const, forget: uploaded ? await ownAttachmentToForget(host, message) : [] };
    }
    const id = host.newId();
    const next = tombstone(message, host.userId, now);
    const replies = await unquote(host, message);
    const payload: DeletePayload = { v: 1, kind: "delete", id, conversationId, sentAt: now, targetId: messageId };
    await host.store.commit({
      messages: [next, ...replies],
      conversations: [withTombstone(conversation, next)],
      // A send still in the air is cancelled too: if it landed, the delete follows it.
      ...(queued ? { deleteOutbox: [messageId] } : {}),
      outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
    });
    return { kind: "deleted" as const, changed: [next, ...replies], forget: await ownAttachmentToForget(host, message) };
  });
  if (result.kind === "cancelled") {
    host.emit({ type: "removed", conversationId, ids: [messageId] });
  } else {
    host.emit({ type: "messages", conversationId, messages: result.changed });
    host.pump();
  }
  host.emit({ type: "conversations" });
  if (result.forget.length) host.forgetAttachments(result.forget);
  return result.kind;
}

/** A `delete` payload arrived. */
export async function receiveDelete(host: ActionHost, payload: DeletePayload, received: ReceivedAction): Promise<ActionOutcome> {
  const { envelope, conversation } = received;
  const target = await host.store.message(payload.targetId);
  if (!target || target.conversationId !== conversation.id || !deletable(target)) return unchanged(received);
  const bySender =
    target.senderUserId === envelope.senderUserId &&
    Date.parse(envelope.receivedAt) - Date.parse(target.sortAt) <= DELETE_WINDOW_MS + DELETE_GRACE_MS;
  if (!bySender && !isAdmin(conversation, envelope.senderUserId)) return unchanged(received);
  const next = tombstone(target, envelope.senderUserId, envelope.receivedAt);
  const replies = await unquote(host, target);
  // This member's own message, deleted from another device of theirs or by an admin:
  // a copy still waiting to be sent from here is cancelled, and its attachment is theirs to delete.
  const queued = target.mine && host.store.outbox().some((entry) => entry.id === target.id);
  const forget = await ownAttachmentToForget(host, target);
  return {
    conversation: withTombstone(conversation, next),
    messages: [next, ...replies],
    ...(queued ? { deleteOutbox: [target.id] } : {}),
    ...(forget.length ? { forgetAttachments: forget } : {}),
  };
}

/** How a deleted message reads, for the bubble and the chat list. Worded here, never stored. */
export function deletedLabel(message: Pick<StoredMessage, "deletedBy" | "senderUserId">, selfId: string): string {
  if (message.deletedBy === selfId) return t("actions.youDeletedThisMessage");
  if (message.deletedBy && message.deletedBy !== message.senderUserId) return t("actions.thisMessageWasDeletedByAn");
  return t("actions.thisMessageWasDeleted");
}
