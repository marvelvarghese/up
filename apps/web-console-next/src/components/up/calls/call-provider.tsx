"use client";

import * as React from "react";
import { useSession } from "@/lib/session";
import type { CallManager } from "@/lib/up/calls/call-manager";
import { startCalls, stopCalls } from "@/lib/up/calls/runtime";
import { useMessenger } from "../messenger-provider";
import { useWorkspace } from "../workspace-context";

const Ctx = React.createContext<CallManager | null>(null);

/**
 * Calls for this device (up-calls CL-1): one call manager for as long as the
 * messenger lives, listening for call signals. Mounted inside the messenger
 * provider. Null while this build has no media layer (lib/up/calls/runtime.ts):
 * CL-1 ships the signalling only, and the screens come with CL-2.
 */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const { client } = useSession();
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const [calls, setCalls] = React.useState<CallManager | null>(null);

  React.useEffect(() => {
    if (!messenger) return;
    const started = startCalls({ messenger, fetchRelay: () => clientRef.current.messaging.createCallRelayCredentials(org.id) });
    if (!started) return;
    setCalls(started);
    return () => {
      setCalls(null);
      stopCalls(started);
    };
  }, [messenger, org.id]);

  return <Ctx.Provider value={calls}>{children}</Ctx.Provider>;
}

/** The call manager, or null when calls are not available on this device. */
export function useCalls(): CallManager | null {
  return React.useContext(Ctx);
}
