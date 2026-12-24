"use client";

/**
 * Settings → Privacy → Screen security (up-safety SF-4). In the phone apps
 * only: a browser gives a page no say over screenshots or the task switcher,
 * so on the web this renders nothing. The switch shows what the native side
 * holds; it is on unless the person turned it off.
 */

import { t } from "@/lib/i18n";
import * as React from "react";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { nativeLockPlugin, screenSecurityDescription, type UpLockPlugin } from "@/lib/up/safety/lock-plugin";
import { upPlatform } from "@/lib/up/platform";

/** Whether this platform has the setting at all: the panel is not drawn where it does not. */
export function hasScreenSecurity(): boolean {
  return upPlatform() !== "web";
}

export function ScreenSecuritySettings() {
  const platform = React.useMemo(() => upPlatform(), []);
  const { toast } = useToast();
  const [plugin, setPlugin] = React.useState<UpLockPlugin | null>(null);
  const [on, setOn] = React.useState<boolean | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (platform === "web") return;
    let cancelled = false;
    void nativeLockPlugin().then(async (found) => {
      if (cancelled || !found) return;
      setPlugin(found);
      setOn((await found.getScreenSecurity()).on);
    });
    return () => {
      cancelled = true;
    };
  }, [platform]);

  if (platform === "web") return null;

  const change = async (next: boolean) => {
    if (!plugin) return;
    setBusy(true);
    try {
      setOn((await plugin.setScreenSecurity({ on: next })).on);
    } catch {
      toast({ kind: "error", title: t("screenSecurity.screenSecurityWasNotChanged"), description: t("screenSecurity.tryAgain") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-start justify-between gap-3" data-testid="screen-security-settings" data-on={on === null ? "unknown" : on ? "true" : "false"}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{on === null ? "…" : on ? t("common.on") : t("common.off")}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{screenSecurityDescription(platform)}</p>
      </div>
      <Switch
        data-testid="screen-security-switch"
        aria-label={t("screenSecurity.screenSecurity")}
        checked={on ?? true}
        disabled={on === null || busy}
        onCheckedChange={(next) => void change(next)}
      />
    </div>
  );
}
