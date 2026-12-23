"use client";

import * as React from "react";

/**
 * Which messages have been on screen (up-flow FL-5): at least half of the
 * bubble inside the thread, while the page is visible. Reported in small
 * batches a moment after they show, by message id.
 */
export function useShownMessages(
  container: React.RefObject<HTMLElement | null>,
  /** Changes when the bubbles change, so new ones are watched. */
  revision: unknown,
  onShown: (ids: string[]) => void,
  /** Changes when everything on screen should be reported afresh (the thread was put somewhere else). */
  epoch: unknown = 0,
): void {
  const latest = React.useRef(onShown);
  latest.current = onShown;
  const observer = React.useRef<IntersectionObserver | null>(null);
  const watched = React.useRef(new WeakSet<Element>());
  const waiting = React.useRef(new Set<string>());
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    const root = container.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const flush = () => {
      timer.current = null;
      if (document.visibilityState !== "visible" || waiting.current.size === 0) return;
      const ids = [...waiting.current];
      waiting.current.clear();
      latest.current(ids);
    };
    const created = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.messageId;
          if (id && entry.isIntersecting) waiting.current.add(id);
        }
        if (waiting.current.size > 0 && timer.current === null) timer.current = setTimeout(flush, 250);
      },
      { root, threshold: 0.5 },
    );
    observer.current = created;
    watched.current = new WeakSet();
    // Shown while the page was hidden: counted when it is looked at again.
    const onVisible = () => {
      if (document.visibilityState === "visible" && waiting.current.size > 0 && timer.current === null) timer.current = setTimeout(flush, 250);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      created.disconnect();
      observer.current = null;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      waiting.current.clear();
    };
  }, [container, epoch]);

  React.useEffect(() => {
    const root = container.current;
    const current = observer.current;
    if (!root || !current) return;
    for (const bubble of Array.from(root.querySelectorAll("[data-message-id]"))) {
      if (watched.current.has(bubble)) continue;
      watched.current.add(bubble);
      current.observe(bubble);
    }
  }, [container, revision, epoch]);
}
