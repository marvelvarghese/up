"use client";

import * as React from "react";
import { Switch } from "@/components/ui/switch";
import { readAlertPref, writeAlertPref, type AlertKind } from "@/lib/up/flow/alerts";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";

/** Settings → Notifications: the sound and the vibration for a new message (up-flow FL-7). On this device only. */
export function AlertSettings({ userId }: { userId: string }) {
  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid="alerts-panel">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{FLOW_STRINGS.alertsTitle}</h3>
      <AlertSwitch kind="sound" userId={userId} label={FLOW_STRINGS.alertSound} detail={FLOW_STRINGS.alertSoundDetail} />
      <AlertSwitch kind="vibration" userId={userId} label={FLOW_STRINGS.alertVibration} detail={FLOW_STRINGS.alertVibrationDetail} />
      <p className="mt-2 text-xs text-muted-foreground">{FLOW_STRINGS.alertsNote}</p>
    </section>
  );
}

function AlertSwitch({ kind, userId, label, detail }: { kind: AlertKind; userId: string; label: string; detail: string }) {
  const [on, setOn] = React.useState(() => readAlertPref(kind, userId));
  const id = `alert-${kind}`;
  return (
    <div className="flex min-h-12 items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p id={`${id}-label`} className="text-sm font-medium text-foreground">
          {label}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
      </div>
      <Switch
        checked={on}
        onCheckedChange={(next) => {
          setOn(next);
          writeAlertPref(kind, userId, next);
        }}
        aria-labelledby={`${id}-label`}
        data-testid={`${id}-switch`}
      />
    </div>
  );
}
