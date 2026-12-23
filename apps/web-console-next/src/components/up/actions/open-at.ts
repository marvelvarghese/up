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

/** Whether the message's bubble is on screen inside the thread, and where the thread is scrolled to. Null: not in the page. */
function onScreen(messageId: string): { element: HTMLElement; visible: boolean; scrolledTo: number } | null {
  const element = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
  if (!element) return null;
  const box = element.getBoundingClientRect();
  const thread = element.closest<HTMLElement>('[data-testid="thread"]');
  const frame = thread?.getBoundingClientRect();
  const top = Math.max(0, frame?.top ?? 0);
  const bottom = Math.min(window.innerHeight, frame?.bottom ?? window.innerHeight);
  return { element, visible: box.bottom > top && box.top < bottom, scrolledTo: thread?.scrollTop ?? window.scrollY };
}

let arriving: ReturnType<typeof setInterval> | null = null;

/**
 * The jump is a smooth scroll, and a smooth scroll can be dropped: the pane
 * beside the thread closing as the row is followed changes the thread's
 * width, and WebKit abandons the animation (the thread then stays where it
 * was). So look again for a short while: if the message is still off screen
 * and the thread has stopped moving, go to it directly. Stops the first
 * time the message is seen on screen, so a member who then scrolls away is
 * not pulled back.
 */
function arrive(messageId: string): void {
  if (arriving !== null) clearInterval(arriving);
  let checks = 0;
  let last: number | null = null;
  arriving = setInterval(() => {
    const found = onScreen(messageId);
    checks += 1;
    const stalled = found !== null && !found.visible && (found.scrolledTo === last || checks >= 10);
    if (found && stalled) found.element.scrollIntoView({ block: "center" });
    last = found?.scrolledTo ?? null;
    if (!found || found.visible || checks >= 10) {
      if (arriving !== null) clearInterval(arriving);
      arriving = null;
    }
  }, 150);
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
        arrive(target);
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
