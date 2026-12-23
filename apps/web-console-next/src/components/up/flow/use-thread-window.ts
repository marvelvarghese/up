"use client";

import * as React from "react";
import {
  EMPTY_WINDOW,
  latestWindow,
  mergeIncoming,
  newerWindow,
  olderWindow,
  windowAround,
  withoutIds,
  type ThreadWindow,
} from "@/lib/up/flow/thread-window";
import type { StoredMessage } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";

export interface ThreadWindowState {
  /** The messages on screen: one unbroken run of the chat's history, oldest first. */
  messages: StoredMessage[];
  loading: boolean;
  hasOlder: boolean;
  /** The window was moved back and does not reach the newest message. */
  hasNewer: boolean;
  /** Messages that arrived past the end of a window that was moved back. */
  below: number;
  loadOlder(): Promise<void>;
  loadNewer(): Promise<void>;
  /** Bring a message into the window. False: it is not on this device. */
  goTo(messageId: string): Promise<boolean>;
  /** Back to the newest messages. */
  toLatest(): Promise<void>;
}

/**
 * One chat's messages as a window that can be extended either way and moved
 * to any message (up-flow FL-4), kept current from the messenger's events.
 * Replaces `useThread` for the conversation screen: the window is always one
 * unbroken run, so a change to an old message cannot make paging skip what
 * lies between.
 */
export function useThreadWindow(conversationId: string | null): ThreadWindowState {
  const { messenger } = useMessenger();
  const [state, setState] = React.useState<{ window: ThreadWindow; below: number; loading: boolean }>({ window: EMPTY_WINDOW, below: 0, loading: true });
  const current = React.useRef(state);
  /** One read at a time; what arrives meanwhile is applied to its result. */
  const reading = React.useRef<Promise<unknown>>(Promise.resolve());
  const during = React.useRef<{ added: StoredMessage[]; removed: string[] } | null>(null);
  const generation = React.useRef(0);

  const publish = React.useCallback((next: { window: ThreadWindow; below: number; loading: boolean }) => {
    current.current = next;
    setState(next);
  }, []);

  /** Run a read of the store against the window as it is then, and apply what arrived while it ran. */
  const read = React.useCallback(
    <T,>(work: (window: ThreadWindow) => Promise<{ window: ThreadWindow; below?: number; value: T }>, fallback: T): Promise<T> => {
      const mine = generation.current;
      const run = reading.current.then(async () => {
        if (mine !== generation.current) return fallback;
        during.current = { added: [], removed: [] };
        try {
          const result = await work(current.current.window);
          if (mine !== generation.current) return fallback;
          const arrived = during.current ?? { added: [], removed: [] };
          const merged = mergeIncoming(result.window, arrived.added);
          publish({
            window: withoutIds(merged.window, arrived.removed),
            below: (result.below ?? current.current.below) + merged.below,
            loading: false,
          });
          return result.value;
        } finally {
          during.current = null;
        }
      });
      reading.current = run.catch(() => undefined);
      return run;
    },
    [publish],
  );

  React.useEffect(() => {
    generation.current += 1;
    reading.current = Promise.resolve();
    during.current = null;
    publish({ window: EMPTY_WINDOW, below: 0, loading: Boolean(conversationId) || !messenger });
    if (!messenger || !conversationId) return;
    const unsubscribe = messenger.subscribe((event) => {
      if (event.type !== "messages" && event.type !== "removed") return;
      if (event.conversationId !== conversationId) return;
      if (during.current) {
        if (event.type === "messages") during.current.added.push(...event.messages);
        else during.current.removed.push(...event.ids);
        return;
      }
      const now = current.current;
      if (event.type === "messages") {
        const merged = mergeIncoming(now.window, event.messages);
        if (merged.window !== now.window || merged.below > 0) publish({ ...now, window: merged.window, below: now.below + merged.below });
      } else {
        const window = withoutIds(now.window, event.ids);
        if (window !== now.window) publish({ ...now, window });
      }
    });
    void read(async () => ({ window: await latestWindow(messenger.store, conversationId), below: 0, value: undefined }), undefined);
    return unsubscribe;
  }, [messenger, conversationId, publish, read]);

  const loadOlder = React.useCallback(async () => {
    if (!messenger || !conversationId) return;
    await read(async (window) => ({ window: await olderWindow(messenger.store, conversationId, window), value: undefined }), undefined);
  }, [messenger, conversationId, read]);

  const loadNewer = React.useCallback(async () => {
    if (!messenger || !conversationId) return;
    await read(async (window) => {
      const next = await newerWindow(messenger.store, conversationId, window);
      // Caught up with the end: nothing waits below any more.
      return { window: next, ...(next.hasNewer ? {} : { below: 0 }), value: undefined };
    }, undefined);
  }, [messenger, conversationId, read]);

  const goTo = React.useCallback(
    async (messageId: string) => {
      if (!messenger || !conversationId) return false;
      return read(async (window) => {
        const around = await windowAround(messenger.store, conversationId, window, messageId);
        return { window: around.window, ...(around.window.hasNewer ? {} : { below: 0 }), value: around.found };
      }, false);
    },
    [messenger, conversationId, read],
  );

  const toLatest = React.useCallback(async () => {
    if (!messenger || !conversationId) return;
    await read(async (window) => (window.hasNewer ? { window: await latestWindow(messenger.store, conversationId), below: 0, value: undefined } : { window, below: 0, value: undefined }), undefined);
  }, [messenger, conversationId, read]);

  return {
    messages: state.window.messages,
    loading: state.loading,
    hasOlder: state.window.hasOlder,
    hasNewer: state.window.hasNewer,
    below: state.below,
    loadOlder,
    loadNewer,
    goTo,
    toLatest,
  };
}
