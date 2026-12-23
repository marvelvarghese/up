import type * as React from "react";

const MESSAGE = '[data-testid="bubble"]';

/**
 * The message list by keyboard (up-reach RC-4). With focus in the thread,
 * Up and Down move from message to message, Home and End go to the first and
 * the last that are loaded; Page Up and Page Down scroll, as the browser does
 * for a focused scrolling region. A focused message opens its menu with
 * Enter (handled on the message). Typing in a field inside the thread is
 * left alone.
 */
export function onThreadKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement;
  if (target.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]')) return;
  const key = event.key;
  if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "Home" && key !== "End") return;
  const messages = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(MESSAGE));
  if (messages.length === 0) return;
  const current = messages.findIndex((message) => message === target || message.contains(target));
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? messages.length - 1
        : current === -1
          ? messages.length - 1
          : Math.min(messages.length - 1, Math.max(0, current + (key === "ArrowUp" ? -1 : 1)));
  event.preventDefault();
  const message = messages[next]!;
  message.focus();
  message.scrollIntoView?.({ block: "nearest" });
}
