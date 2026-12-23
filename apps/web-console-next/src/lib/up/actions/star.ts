/**
 * Starred messages (up-actions AC-4).
 *
 * A star is this member's own mark on a message: `StoredMessage.starredAt`
 * in this device's encrypted store. To reach the member's other devices it
 * travels as a `star` payload in the message's conversation, encrypted for
 * those devices alone: the send is marked `ownDevicesOnly` (the server holds
 * it to that and wakes nobody for it), the way up-flow's notes about a chat
 * travel. The other people in the chat are sent nothing.
 *
 * A device applies a `star` only when it comes from its own member. From
 * anyone else it is acked and ignored.
 */
import { ownOtherDevices } from "../flow/chat-sync";
import type { MessageStore, StoredMessage } from "../message-store";
import type { Messenger } from "../messenger";
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { unchanged } from "./host";
import type { StarPayload } from "./wire";

/** Messages that can be starred: the ones that say something. */
export function canStar(message: StoredMessage): boolean {
  return message.kind === "text" && !message.deletedBy;
}

/**
 * Star or unstar a message. The mark is stored here at once; telling the
 * member's other devices is best effort (it waits in the outbox while
 * offline, and is not queued at all when they have no other device).
 */
export async function setStarred(
  messenger: Pick<Messenger, "actions" | "primeDevices">,
  conversationId: string,
  messageId: string,
  starred: boolean,
): Promise<StoredMessage | null> {
  const host = messenger.actions;
  const changed = await host.serial(async () => {
    const message = await host.store.message(messageId);
    if (!message || message.conversationId !== conversationId || !canStar(message)) return null;
    if (Boolean(message.starredAt) === starred) return null;
    const next: StoredMessage = { ...message };
    if (starred) next.starredAt = new Date(host.now()).toISOString();
    else delete next.starredAt;
    await host.store.commit({ messages: [next] });
    return next;
  });
  if (!changed) return null;
  host.emit({ type: "messages", conversationId, messages: [changed] });

  let conversation = host.store.conversation(conversationId);
  if (conversation && !conversation.left && conversation.devices === null) {
    await messenger.primeDevices(conversationId).catch(() => undefined);
    conversation = host.store.conversation(conversationId);
  }
  if (!conversation || conversation.left) return changed;
  // No other device of this member's in the chat: nobody to tell.
  if (conversation.devices !== null && ownOtherDevices(conversation.devices, host.userId, host.deviceId).length === 0) return changed;
  await host.serial(async () => {
    const id = host.newId();
    const now = new Date(host.now()).toISOString();
    const payload: StarPayload = { v: 1, kind: "star", id, conversationId, sentAt: now, targetId: messageId, starred };
    await host.store.commit({ outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }] });
  });
  host.pump();
  return changed;
}

/** A `star` payload arrived. */
export async function receiveStar(host: ActionHost, payload: StarPayload, received: ReceivedAction): Promise<ActionOutcome> {
  if (!received.fromSelf) return unchanged(received);
  const target = await host.store.message(payload.targetId);
  if (!target || target.conversationId !== received.conversation.id || !canStar(target)) return unchanged(received);
  if (Boolean(target.starredAt) === payload.starred) return unchanged(received);
  const next: StoredMessage = { ...target };
  if (payload.starred) next.starredAt = payload.sentAt;
  else delete next.starredAt;
  return { conversation: received.conversation, messages: [next] };
}

/**
 * This device's starred messages, newest first: of one chat, or of every
 * chat. Read from the encrypted store; nothing is fetched.
 */
export async function starredMessages(store: MessageStore, conversationId?: string): Promise<StoredMessage[]> {
  const out: StoredMessage[] = [];
  const conversations = conversationId ? [conversationId] : store.conversations().map((conversation) => conversation.id);
  for (const id of conversations) {
    let before: string | null = null;
    for (;;) {
      const page = await store.page(id, before, 500);
      for (const message of page) if (message.starredAt && canStar(message)) out.push(message);
      const first = page[0];
      if (page.length < 500 || !first) break;
      before = `${first.sortAt}|${first.id}`;
    }
  }
  return out.sort((a, b) => (a.sortAt < b.sortAt ? 1 : a.sortAt > b.sortAt ? -1 : a.id < b.id ? 1 : -1));
}
