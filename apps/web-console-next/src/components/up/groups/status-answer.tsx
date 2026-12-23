"use client";

import * as React from "react";
import { CircleDashed, SendHorizontal } from "lucide-react";
import { STATUS_REACTIONS, answerStatus, type StatusReply } from "@/lib/up/groups/status-reply";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import type { StatusContent } from "@/lib/up/status";
import { MAX_TEXT_LENGTH } from "@/lib/up/wire";
import { useMessenger } from "../messenger-provider";

const S = GROUP_STRINGS.statusReply;

/**
 * Under someone else's Status (up-groups GR-4): quick reactions and a reply
 * field. Either one is sent as a message in the direct chat with the poster,
 * quoting the Status. `onActive` tells the viewer to hold the clock while the
 * member writes.
 */
export function StatusAnswerBar({
  authorUserId,
  authorName,
  statusId,
  content,
  onActive,
  onSent,
}: {
  authorUserId: string;
  authorName: string;
  statusId: string;
  /** Null until the item has opened: nothing can be quoted before that. */
  content: StatusContent | null;
  onActive(active: boolean): void;
  onSent(kind: "reply" | "reaction"): void;
}) {
  const { messenger } = useMessenger();
  const [text, setText] = React.useState("");
  const [focused, setFocused] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Another item: a half-written reply was for the one before.
  React.useEffect(() => {
    setText("");
    setError(null);
  }, [statusId]);

  const active = focused || text.length > 0 || sending;
  React.useEffect(() => {
    onActive(active);
    return () => onActive(false);
    // `onActive` is the viewer's setter.
  }, [active]);

  const send = async (answer: { text: string } | { reaction: string }) => {
    if (!messenger || !content || sending) return;
    setSending(true);
    setError(null);
    try {
      await answerStatus(messenger, { authorUserId, statusId, content }, answer);
      if ("text" in answer) setText("");
      onSent("reaction" in answer ? "reaction" : "reply");
    } catch {
      setError(S.failed);
    } finally {
      setSending(false);
    }
  };

  const ready = Boolean(messenger && content);
  return (
    <div className="px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2" data-testid="status-answer">
      <div className="mb-2 flex justify-center gap-1.5" role="group" aria-label={S.reactions}>
        {STATUS_REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={S.reactWith(emoji)}
            data-testid="status-reaction"
            data-emoji={emoji}
            disabled={!ready || sending}
            onClick={() => void send({ reaction: emoji })}
            className="grid h-11 w-11 place-items-center rounded-full text-2xl outline-none transition-transform hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white active:scale-90 disabled:opacity-40"
          >
            {emoji}
          </button>
        ))}
      </div>
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void send({ text });
        }}
      >
        <label className="min-w-0 flex-1">
          <span className="sr-only">{S.fieldLabel(authorName)}</span>
          <input
            type="text"
            value={text}
            maxLength={MAX_TEXT_LENGTH}
            placeholder={S.placeholder(authorName)}
            disabled={!ready}
            data-testid="status-reply-input"
            onChange={(event) => setText(event.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            // The viewer's own keys (arrows, Escape) are for moving between items, not for editing.
            onKeyDown={(event) => event.stopPropagation()}
            className="h-11 w-full rounded-full border border-white/30 bg-black/40 px-4 text-[16px] text-white outline-none placeholder:text-white/60 focus-visible:border-white disabled:opacity-50 wide:text-sm"
          />
        </label>
        <button
          type="submit"
          aria-label={S.send}
          data-testid="status-reply-send"
          disabled={!ready || sending || !text.trim()}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white text-black outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:opacity-40"
        >
          <SendHorizontal className="h-5 w-5" aria-hidden />
        </button>
      </form>
      {error && (
        <p className="mt-2 text-center text-xs text-red-300" role="alert" data-testid="status-reply-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** In a bubble: the Status a message answers, as a quote above the text (up-groups GR-4). */
export function StatusReplyQuote({ reply, mine }: { reply: StatusReply; mine: boolean }) {
  const excerpt = reply.excerpt || (reply.kind === "image" ? S.photo : S.status);
  return (
    <div
      className="mb-1 flex items-start gap-1.5 rounded-md border-l-[3px] border-up-accent bg-black/5 px-2 py-1 text-xs dark:bg-white/10"
      data-testid="status-reply-quote"
    >
      <CircleDashed className="mt-0.5 h-3.5 w-3.5 shrink-0 text-up-accent" aria-hidden />
      <span className="min-w-0">
        <span className="block font-semibold text-up-accent">{mine ? S.quoteTheirs : S.quoteYours}</span>
        <span className="block truncate text-muted-foreground">{excerpt}</span>
      </span>
    </div>
  );
}
