"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { requestJump } from "@/lib/up/flow/jump";
import { SearchAborted, scanMessages, searchNeedle } from "@/lib/up/flow/search";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import { useMessenger } from "../messenger-provider";

/** The most matches a search inside a chat steps through. */
const MAX_MATCHES = 500;
const TYPING_PAUSE_MS = 150;

/** The button in a chat's header that opens its search. */
export function ChatSearchButton({ onClick, pressed }: { onClick: () => void; pressed: boolean }) {
  return (
    <button
      type="button"
      aria-label={FLOW_STRINGS.searchInChat}
      title={FLOW_STRINGS.searchInChat}
      aria-pressed={pressed}
      data-testid="thread-search-open"
      onClick={onClick}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring wide:h-9 wide:w-9"
    >
      <Search className="h-5 w-5" aria-hidden />
    </button>
  );
}

/**
 * Search inside one chat (up-flow FL-4): a field, how many messages match
 * and which one is shown, and older / newer. Each step asks the thread to go
 * to that message, loaded or not. The scan reads this device's store in
 * batches and is dropped when the text changes.
 */
export function ChatSearchBar({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { messenger } = useMessenger();
  const [query, setQuery] = React.useState("");
  const [matches, setMatches] = React.useState<string[] | null>(null);
  const [index, setIndex] = React.useState(0);
  const [searching, setSearching] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    input.current?.focus();
  }, []);

  React.useEffect(() => {
    setMatches(null);
    setIndex(0);
    if (!messenger || !searchNeedle(query)) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      scanMessages(messenger.store, { conversationIds: [conversationId], query, limit: MAX_MATCHES, signal: controller.signal })
        .then((found) => {
          // Newest first: the search opens on the latest match.
          const ids = found.hits.map((hit) => hit.id);
          setMatches(ids);
          setSearching(false);
          if (ids[0]) requestJump(conversationId, ids[0]);
        })
        .catch((error) => {
          if (!(error instanceof SearchAborted)) setSearching(false);
        });
    }, TYPING_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [messenger, conversationId, query]);

  const step = (by: number) => {
    if (!matches || matches.length === 0) return;
    const next = Math.max(0, Math.min(matches.length - 1, index + by));
    if (next === index) return;
    setIndex(next);
    requestJump(conversationId, matches[next]!);
  };

  const total = matches?.length ?? 0;
  const status = !searchNeedle(query)
    ? ""
    : searching || matches === null
      ? FLOW_STRINGS.searchSearching
      : total === 0
        ? FLOW_STRINGS.searchNoMatches
        : FLOW_STRINGS.searchPosition(index + 1, total);

  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b bg-up-pane px-2 wide:px-4" role="search" data-testid="thread-search">
      <label className="relative min-w-0 flex-1">
        <span className="sr-only">{FLOW_STRINGS.searchInChat}</span>
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              // Enter goes back through the chat; Shift+Enter forward again.
              step(event.shiftKey ? -1 : 1);
            } else if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder={FLOW_STRINGS.searchPlaceholder}
          data-testid="thread-search-input"
          className="h-9 w-full rounded-xl border border-transparent bg-up-row ps-9 pe-3 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:text-sm"
        />
      </label>
      <span className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground" aria-live="polite" data-testid="thread-search-count">
        {status}
      </span>
      <StepButton label={FLOW_STRINGS.searchOlder} testid="thread-search-older" disabled={total === 0 || index >= total - 1} onClick={() => step(1)}>
        <ChevronUp className="h-5 w-5" aria-hidden />
      </StepButton>
      <StepButton label={FLOW_STRINGS.searchNewer} testid="thread-search-newer" disabled={total === 0 || index <= 0} onClick={() => step(-1)}>
        <ChevronDown className="h-5 w-5" aria-hidden />
      </StepButton>
      <StepButton label={FLOW_STRINGS.searchClose} testid="thread-search-close" onClick={onClose}>
        <X className="h-5 w-5" aria-hidden />
      </StepButton>
    </div>
  );
}

function StepButton({
  label,
  testid,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  testid: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testid}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent wide:h-9 wide:w-9",
      )}
    >
      {children}
    </button>
  );
}
