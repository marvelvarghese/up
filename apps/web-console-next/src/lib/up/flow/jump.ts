/**
 * "Open this chat at this message" (up-flow FL-4): asked by a search result
 * or the search inside a chat, answered by the thread of that chat when it is
 * on screen. Kept in memory only, so the message's id is never in a URL.
 */
export interface JumpRequest {
  conversationId: string;
  messageId: string;
}

let waiting: JumpRequest | null = null;
const listeners = new Set<(request: JumpRequest) => void>();

/** Ask the chat's thread to go to a message. If the chat is not open yet, the request waits for it. */
export function requestJump(conversationId: string, messageId: string): void {
  waiting = { conversationId, messageId };
  for (const listener of [...listeners]) listener(waiting);
}

/** The message a chat was asked to open at, once: taking it clears it. */
export function takeJump(conversationId: string): string | null {
  if (waiting?.conversationId !== conversationId) return null;
  const { messageId } = waiting;
  waiting = null;
  return messageId;
}

/** Hear of requests as they are made (the thread that is on screen). */
export function onJump(listener: (request: JumpRequest) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
