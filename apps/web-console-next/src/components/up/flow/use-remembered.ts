"use client";

import * as React from "react";
import { recall, remember, withRemembered, type RememberedKind } from "@/lib/up/flow/remembered";

interface Live<T> {
  data: T | null;
  loading: boolean;
  error: { code: string; message: string } | null;
}

/**
 * An answer from the server, kept on the device each time it arrives, and
 * the kept one shown when the server cannot be reached (up-flow FL-6).
 * `enabled` false reads nothing (before the session is known).
 */
export function useRemembered<T>(kind: RememberedKind, scope: string, live: Live<T>, enabled = true): Live<T> & { offline: boolean } {
  React.useEffect(() => {
    if (live.data !== null) remember(kind, scope, live.data);
  }, [kind, scope, live.data]);
  const remembered = React.useMemo(() => (enabled ? recall<T>(kind, scope) : null), [kind, scope, enabled]);
  const wasOffline = React.useRef(false);
  const shown = withRemembered(live, remembered, wasOffline.current);
  React.useEffect(() => {
    wasOffline.current = shown.offline;
  }, [shown.offline]);
  return shown;
}
