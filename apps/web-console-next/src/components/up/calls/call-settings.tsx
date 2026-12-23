"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { readRelayOnlyPref, writeRelayOnlyPref } from "@/lib/up/calls/prefs";
import { CALL_STRINGS as S } from "@/lib/up/calls/strings";
import { useCall } from "./call-provider";

/**
 * "Always relay calls" (up-calls design §5.6): calls take the relay only, so
 * the other person never learns this device's IP address. Shown only where
 * this device can make calls. `Panel` is the settings page's own panel.
 */
export function CallSettings({ userId, Panel }: { userId: string; Panel: React.ComponentType<{ title?: string; testid?: string; children: React.ReactNode }> }) {
  const { calls, relay, askRelay } = useCall();
  const [on, setOn] = React.useState(() => readRelayOnlyPref(userId));
  // With the choice on, a server without a relay means calls cannot connect: find out, and say so.
  React.useEffect(() => {
    if (on && calls) askRelay();
  }, [on, calls, askRelay]);
  if (!calls) return null;
  const toggle = () => {
    const next = !on;
    setOn(next);
    writeRelayOnlyPref(userId, next);
  };
  return (
    <Panel title={S.relayOnlyTitle} testid="call-relay-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{on ? S.on : S.off}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{S.relayOnlyBody}</p>
          {on && relay === "not_configured" && (
            <p className="mt-1 text-xs font-medium text-foreground" data-testid="call-relay-none">
              {S.relayOnlyNoRelay}
            </p>
          )}
        </div>
        <Button variant={on ? "outline" : "default"} size="sm" onClick={toggle} data-testid="call-relay-toggle">
          {on ? S.turnOff : S.turnOn}
        </Button>
      </div>
    </Panel>
  );
}
