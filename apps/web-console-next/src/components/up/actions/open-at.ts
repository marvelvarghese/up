"use client";

/**
 * "Open the chat at this message" (up-actions AC-4): a list elsewhere (the
 * starred messages) names a message, the thread scrolls to it and marks it,
 * loading older pages until it is there.
 *
 * The request is kept here, not in the address: the list calls
 * `openChatAt` as its link is followed, and the thread (already on screen,
 * or mounted by the navigation) picks it up through `useOpenAtMessage`.
 */
import * as React from "react";
import type { StoredMessage } from "@/lib/up/message-store";

let pending: { conversationId: string; messageId: string } | null = null;
const listeners = new Set<() => void>();

/** Ask the thread of `conversationId` to show `messageId`. */
export function openChatAt(conversationId: string, messageId: string): void {
  pending = { conversationId, messageId };
  for (const listener of [...listeners]) listener();
}

function take(conversationId: string): string | null {
  if (pending?.conversationId !== conversationId) return null;
  const { messageId } = pending;
  pending = null;
  return messageId;
}

export function useOpenAtMessage(
  conversationId: string,
  thread: { messages: StoredMessage[]; loading: boolean; hasMore: boolean; loadOlder(): Promise<void> },
  jump: (messageId: string) => void,
): void {
  const [target, setTarget] = React.useState<string | null>(null);
  React.useEffect(() => {
    const check = () => {
      const next = take(conversationId);
      if (next) setTarget(next);
    };
    check();
    listeners.add(check);
    return () => {
      listeners.delete(check);
    };
  }, [conversationId]);

  const { messages, loading, hasMore, loadOlder } = thread;
  React.useEffect(() => {
    if (!target || loading) return;
    if (messages.some((message) => message.id === target)) {
      // After this render's rows are laid out (and the thread's own scroll to the bottom has run).
      const frame = requestAnimationFrame(() => {
        jump(target);
        setTarget(null);
      });
      // If the thread changes first, this effect runs again and asks for a new frame.
      return () => cancelAnimationFrame(frame);
    }
    if (hasMore) void loadOlder();
    else setTarget(null); // Not on this device any more.
    return undefined;
  }, [target, messages, loading, hasMore, loadOlder, jump]);
}
