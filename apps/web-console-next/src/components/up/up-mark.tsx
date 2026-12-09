import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * Up's own mark: an upward chevron on the accent colour. Drawn here so the
 * app ships no brand asset it did not make.
 */
export function UpMark({ className, title = "Up" }: { className?: string; title?: string }) {
  return (
    <span
      role="img"
      aria-label={title}
      className={cn(
        "inline-grid h-9 w-9 shrink-0 place-items-center rounded-[28%] bg-up-accent text-up-accent-foreground",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" className="h-[58%] w-[58%]" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 14.5 12 8.5l6 6" />
      </svg>
    </span>
  );
}
