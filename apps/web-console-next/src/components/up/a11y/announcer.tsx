"use client";

import * as React from "react";

/**
 * A polite live region (up-reach RC-4): what is put in it is read out by a
 * screen reader when it next pauses, without moving focus. It is in the page
 * from the start and only its text changes, which is what makes assistive
 * technology notice; it is not drawn.
 */
export function Announcer({ text, testId = "announcer" }: { text: string; testId?: string }) {
  return (
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid={testId}>
      {text}
    </p>
  );
}

/**
 * Text for an `Announcer`, and how to change it. The same words twice in a
 * row are still two announcements: the second differs by an invisible
 * character, so the region's content changes.
 */
export function useAnnouncement(): [text: string, announce: (next: string) => void] {
  const [state, setState] = React.useState({ text: "", flip: false });
  const announce = React.useCallback((next: string) => {
    setState((current) => ({ text: next, flip: current.text === next ? !current.flip : false }));
  }, []);
  return [state.text === "" ? "" : state.flip ? `${state.text}\u00a0` : state.text, announce];
}
