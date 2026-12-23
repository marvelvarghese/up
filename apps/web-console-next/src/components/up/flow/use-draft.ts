"use client";

import * as React from "react";
import { DRAFT_SAVE_DELAY_MS, draftText } from "@/lib/up/flow/drafts";
import type { ConversationRecord } from "@/lib/up/message-store";

interface DraftTarget {
  setDraft(conversationId: string, text: string): Promise<void>;
}

export interface DraftBinding {
  /** Remount the composer when this changes: it then starts from `initialText`. */
  key: string;
  /** What the composer starts with: the chat's draft. */
  initialText: string;
  /** Every change of the composer's text. */
  onTextChange: (text: string) => void;
}

/**
 * The composer's text as a draft of its chat (up-flow FL-3). The text is
 * written a moment after typing rests, and at once when it is emptied (a
 * sent message leaves no draft behind), when the chat is left and when the
 * page is hidden or closed.
 */
export function useDraft(target: DraftTarget | null, conversation: ConversationRecord | null): DraftBinding {
  const id = conversation?.id ?? null;
  // The draft as it was when this chat was opened; later saves must not reset the composer.
  const initial = React.useMemo(() => draftText(conversation), [id]);
  const pending = React.useRef<{ id: string; text: string } | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestTarget = React.useRef(target);
  latestTarget.current = target;

  const flush = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const waiting = pending.current;
    pending.current = null;
    if (waiting) void latestTarget.current?.setDraft(waiting.id, waiting.text).catch(() => undefined);
  }, []);

  // Leaving the chat, or the app going away: write what is waiting.
  React.useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [id, flush]);

  const onTextChange = React.useCallback(
    (text: string) => {
      if (!id) return;
      pending.current = { id, text };
      if (timer.current) clearTimeout(timer.current);
      if (text.trim() === "") return flush();
      timer.current = setTimeout(flush, DRAFT_SAVE_DELAY_MS);
    },
    [id, flush],
  );

  return { key: id ?? "no-chat", initialText: initial, onTextChange };
}
