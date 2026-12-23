"use client";

import * as React from "react";
import { ArrowDown } from "lucide-react";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import { unreadLabel } from "@/lib/up/thread-layout";

/** The line above the first unread message (up-flow FL-5). */
export function UnreadDivider() {
  return (
    // RC-4: the list's item stays an item (a list may hold nothing else); the separator is inside it.
    <li className="my-2 px-3" data-testid="unread-divider">
      <div className="flex items-center gap-3" role="separator" aria-label={FLOW_STRINGS.unreadMessages}>
        <span className="h-px flex-1 bg-up-accent/40" aria-hidden />
        <span className="rounded-full bg-up-pane px-3 py-1 text-[12px] font-medium leading-4 text-up-accent shadow-sm">{FLOW_STRINGS.unreadMessages}</span>
        <span className="h-px flex-1 bg-up-accent/40" aria-hidden />
      </div>
    </li>
  );
}

/** Back to the latest messages, with how many are unread below (up-flow FL-5). */
export function JumpToLatestButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={count > 0 ? FLOW_STRINGS.unreadBelow(count) : FLOW_STRINGS.goToLatest}
      title={FLOW_STRINGS.goToLatest}
      data-testid="jump-to-latest"
      className="absolute bottom-3 right-3 grid h-11 w-11 place-items-center rounded-full border bg-up-pane text-muted-foreground shadow-lg outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowDown className="h-5 w-5" aria-hidden />
      {count > 0 && (
        <span
          className="absolute -top-1.5 right-0 grid h-5 min-w-5 place-items-center rounded-full bg-up-accent px-1.5 text-[11px] font-semibold leading-none text-up-accent-foreground"
          data-testid="jump-to-latest-count"
          aria-hidden
        >
          {unreadLabel(count)}
        </span>
      )}
    </button>
  );
}
