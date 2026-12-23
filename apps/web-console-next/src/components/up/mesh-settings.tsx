"use client";

import * as React from "react";
import { ExternalLink, Loader2, RefreshCw, Waypoints } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatBytes } from "@/lib/up/attachments";
import type { MeshControl, MeshSnapshot } from "@/lib/up/mesh/mesh-control";
import {
  MESH_MODE_CHOICES,
  describeCredential,
  describeHeld,
  describePack,
  describePermission,
  summarizeMesh,
  type MeshHeadline,
} from "@/lib/up/mesh/mesh-describe";
import type { MeshPreference } from "@/lib/up/mesh/mesh-preference";
import type { MeshPermissions } from "@/lib/up/mesh/plugin";
import { personName } from "@/lib/up/people";
import { upPlatform, type NavStyle } from "@/lib/up/platform";
import { useMessenger } from "./messenger-provider";
import { useNavStyle } from "./nav";
import { usePeople, useWorkspace } from "./workspace-context";

/**
 * Settings → Mesh (up-mesh MS-14): what the offline mesh is doing on this
 * phone, and the person's say over it: when it runs, over which radios, and
 * whether it carries for others. In a browser there is no mesh, and the page
 * says where it works.
 */
export function MeshSection() {
  const { meshControl } = useMessenger();
  const [platform, setPlatform] = React.useState<"web" | "ios" | "android" | null>(null);
  React.useEffect(() => setPlatform(upPlatform()), []);
  if (platform === null) return null;
  if (platform === "web") return <MeshOnTheWeb />;
  if (!meshControl) {
    return (
      <Card testid="mesh-starting">
        <p className="text-sm text-muted-foreground">Setting up the mesh on this phone…</p>
      </Card>
    );
  }
  return <MeshOnThisPhone control={meshControl} />;
}

function MeshOnTheWeb() {
  return (
    <Card testid="mesh-web">
      <div className="flex items-start gap-3">
        <MeshMark state="off" />
        <div className="min-w-0 space-y-2 text-sm">
          <p className="font-medium text-foreground">The mesh works in the phone apps</p>
          <p className="text-muted-foreground">
            With no internet, Up for iPhone and Android passes messages between members&apos; phones nearby, over Bluetooth and
            the local Wi-Fi, still end-to-end encrypted. A browser can&apos;t reach nearby phones that way, so there is
            nothing to set here.
          </p>
          <p className="text-muted-foreground">Open Settings → Mesh in the phone app to see who is in reach and choose when the mesh runs.</p>
        </div>
      </div>
    </Card>
  );
}

function useSnapshot(control: MeshControl): MeshSnapshot {
  const [snapshot, setSnapshot] = React.useState(() => control.snapshot());
  React.useEffect(() => {
    const read = () => setSnapshot(control.snapshot());
    read();
    const off = control.subscribe(read);
    // What this phone holds for others changes with no event: look again now and then.
    const timer = window.setInterval(read, 2_000);
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, [control]);
  return snapshot;
}

function MeshOnThisPhone({ control }: { control: MeshControl }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const { toast } = useToast();
  const style = useNavStyle();
  const snapshot = useSnapshot(control);
  const { preference } = snapshot;
  const summary = summarizeMesh(snapshot);
  const [busy, setBusy] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [permissions, setPermissions] = React.useState<MeshPermissions | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const read = () =>
      void control.permissions().then((p) => {
        if (!cancelled) setPermissions(p);
      });
    read();
    // Back from the system's settings: the answer may have changed.
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [control, snapshot.status.state]);

  const change = async (patch: Partial<MeshPreference>) => {
    setBusy(true);
    try {
      await control.setPreference(patch);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      const ok = await control.refreshNow();
      toast(
        ok
          ? { kind: "success", title: "Mesh credential and offline keys refreshed" }
          : { kind: "error", title: "Could not refresh", description: "Up could not reach the server. Try again when you're online." },
      );
    } finally {
      setRefreshing(false);
    }
  };

  const openSystemSettings = async () => {
    if (!(await control.openSystemSettings())) {
      toast({ kind: "error", title: "Could not open the system's settings", description: "Open them yourself and find Up." });
    }
  };

  // One line a person, however many of their devices are in reach.
  const names: string[] = [];
  let unnamed = 0;
  const seen = new Set<string>();
  for (const peer of snapshot.nearby) {
    const person = peer.userId ? people.data?.people.find((candidate) => candidate.userId === peer.userId) : undefined;
    if (!peer.userId || !person) {
      unnamed++;
    } else if (!seen.has(peer.userId)) {
      seen.add(peer.userId);
      names.push(personName(person));
    }
  }

  const bluetooth = describePermission("bluetooth", permissions?.bluetooth ?? null, control.platform);
  const localNetwork = describePermission("localNetwork", permissions?.localNetwork ?? null, control.platform);
  const now = Date.now();
  const credential = describeCredential(snapshot.credentialExpiresAt, now);
  const pack = describePack(snapshot.packFetchedAt);
  const running = (transport: string) => snapshot.transports.includes(transport);
  // A radio the system refuses is not in use, whatever the plugin started.
  const bluetoothInUse = running("ble") && permissions?.bluetooth !== "denied" && permissions?.bluetooth !== "unsupported";

  return (
    <div className="space-y-4" data-testid="mesh-page" data-style={style}>
      <Card testid="mesh-status">
        <div className="flex items-start gap-3" role="status" data-testid="mesh-state" data-state={summary.state}>
          <MeshMark state={summary.state} />
          <div className="min-w-0">
            <p className={cn("text-[17px] font-semibold leading-6", summary.state === "on" ? "text-up-mesh" : "text-foreground")}>{summary.title}</p>
            <p className="mt-0.5 text-sm text-muted-foreground">{summary.detail}</p>
          </div>
        </div>
        {snapshot.status.state === "on" && snapshot.nearby.length > 0 && (
          <div className="mt-3 border-t pt-3">
            <p className="text-xs font-medium text-muted-foreground">In reach now</p>
            <ul className="mt-1.5 space-y-1.5" data-testid="mesh-nearby">
              {names.map((name) => (
                <li key={name} className="flex items-center gap-2 text-sm">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-up-mesh" aria-hidden />
                  <span className="min-w-0 truncate">{name}</span>
                </li>
              ))}
              {unnamed > 0 && (
                <li className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-up-mesh/60" aria-hidden />
                  {unnamed} {unnamed === 1 ? "device" : "devices"} of members this phone has no name for yet
                </li>
              )}
            </ul>
          </div>
        )}
      </Card>

      <Group title="When the mesh runs" style={style} testid="mesh-mode">
        <div role="radiogroup" aria-label="When the mesh runs">
          {MESH_MODE_CHOICES.map((choice, index) => {
            const selected = preference.mode === choice.id;
            return (
              <button
                key={choice.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                data-testid={`mesh-mode-${choice.id}`}
                onClick={() => void change({ mode: choice.id })}
                className={cn(
                  "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors focus-visible:bg-up-accent-soft",
                  index > 0 && "border-t border-foreground/[0.08]",
                  !selected && "hover:bg-up-row",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "grid h-5 w-5 shrink-0 place-items-center rounded-full border-2",
                    selected ? "border-up-mesh" : "border-muted-foreground/50",
                  )}
                >
                  {selected && <span className="h-2.5 w-2.5 rounded-full bg-up-mesh" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] leading-5">{choice.label}</span>
                  <span className="block text-[13px] leading-[18px] text-muted-foreground">{choice.detail}</span>
                </span>
              </button>
            );
          })}
        </div>
      </Group>

      <Group title="Radios" style={style} testid="mesh-radios">
        <SwitchRow
          id="mesh-wifi"
          label="Wi-Fi"
          detail={`Members on the same Wi-Fi or hotspot.${running("lan") ? " In use now." : ""}`}
          note={`Local network: ${localNetwork.text}`}
          noteProblem={localNetwork.problem}
          noteTestid="mesh-permission-wifi"
          checked={preference.wifi}
          disabled={busy}
          onChange={(wifi) => void change({ wifi })}
        />
        <SwitchRow
          id="mesh-bluetooth"
          label="Bluetooth"
          detail={`Members within a few rooms, with no network at all.${bluetoothInUse ? " In use now." : ""}`}
          note={`Bluetooth: ${bluetooth.text}`}
          noteProblem={bluetooth.problem}
          noteTestid="mesh-permission-bluetooth"
          checked={preference.bluetooth}
          disabled={busy}
          onChange={(value) => void change({ bluetooth: value })}
          divided
        />
        <div className="border-t border-foreground/[0.08] px-4 py-3">
          <Button variant="outline" size="sm" onClick={() => void openSystemSettings()} data-testid="mesh-open-system-settings">
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
            Open the system&apos;s settings for Up
          </Button>
        </div>
      </Group>

      <Group title="Offline readiness" style={style} testid="mesh-readiness">
        <dl className="space-y-2 px-4 py-3 text-sm">
          <Fact label="Mesh credential" value={credential.text} problem={credential.problem} testid="mesh-credential" />
          <Fact label="Offline keys refreshed" value={pack.text} problem={pack.problem} testid="mesh-pack" />
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-foreground/[0.08] px-4 py-3">
          <p className="min-w-0 flex-1 text-[13px] leading-[18px] text-muted-foreground">
            Up refreshes both by itself while online. Refresh before you go somewhere with no signal.
          </p>
          <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing} data-testid="mesh-refresh">
            {refreshing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            {refreshing ? "Refreshing…" : "Refresh now"}
          </Button>
        </div>
      </Group>

      <Group title="Relaying" style={style} testid="mesh-relay">
        <SwitchRow
          id="mesh-relay-switch"
          label="Relay for others"
          detail="Pass on and hold messages for members who are out of each other's reach. Off, this phone only sends and receives its own."
          note={describeHeld(snapshot.held, formatBytes)}
          noteTestid="mesh-held"
          checked={preference.relay}
          disabled={busy}
          onChange={(relay) => void change({ relay })}
        />
        {control.platform === "ios" && (
          <SwitchRow
            id="mesh-background-relay"
            label="Background relay"
            detail={
              preference.relay
                ? "Keep relaying over Bluetooth while Up is off screen. Off, this iPhone leaves the mesh when you leave Up."
                : "Needs relaying: off screen, the relay both carries for others and receives for you."
            }
            checked={preference.relay && preference.backgroundRelay}
            disabled={busy || !preference.relay}
            onChange={(backgroundRelay) => void change({ backgroundRelay })}
            divided
          />
        )}
      </Group>
    </div>
  );
}

const MARK: Record<MeshHeadline, string> = {
  on: "bg-up-mesh-soft text-up-mesh",
  standby: "bg-up-mesh-soft text-up-mesh opacity-70",
  "not-ready": "bg-muted text-muted-foreground",
  off: "bg-muted text-muted-foreground",
};

function MeshMark({ state }: { state: MeshHeadline }) {
  return (
    <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-full", MARK[state])} aria-hidden>
      <Waypoints className="h-5 w-5" />
    </span>
  );
}

function Card({ children, testid }: { children: React.ReactNode; testid?: string }) {
  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid={testid}>
      {children}
    </section>
  );
}

/**
 * A titled list of rows, drawn as the platform draws its settings (UP-24):
 * small capitals over the list on Apple's, the accent colour on Android.
 */
function Group({ title, style, testid, children }: { title: string; style: NavStyle; testid: string; children: React.ReactNode }) {
  const headingId = `${testid}-title`;
  return (
    <section aria-labelledby={headingId} data-testid={testid}>
      <h3
        id={headingId}
        className={cn(
          "px-4 pb-1.5",
          style === "ios" ? "text-[13px] font-medium uppercase tracking-[0.04em] text-muted-foreground" : "text-[14px] font-semibold text-up-accent",
        )}
      >
        {title}
      </h3>
      <div className="overflow-hidden rounded-xl border bg-up-pane">{children}</div>
    </section>
  );
}

function SwitchRow({
  id,
  label,
  detail,
  note,
  noteProblem,
  noteTestid,
  checked,
  disabled,
  onChange,
  divided,
}: {
  id: string;
  label: string;
  detail: string;
  note?: string;
  noteProblem?: boolean;
  noteTestid?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  divided?: boolean;
}) {
  return (
    <div className={cn("flex items-start gap-3 px-4 py-3", divided && "border-t border-foreground/[0.08]")}>
      <div className="min-w-0 flex-1">
        <p id={`${id}-label`} className="text-[15px] leading-5">
          {label}
        </p>
        <p className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{detail}</p>
        {note && (
          <p className={cn("mt-1 text-[13px] leading-[18px]", noteProblem ? "text-destructive" : "text-muted-foreground")} data-testid={noteTestid}>
            {note}
          </p>
        )}
      </div>
      {/* The switch is small; the padding around it makes the place to tap 44 px. */}
      <span className="-m-3 shrink-0 p-3">
        <Switch
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled === true}
          aria-labelledby={`${id}-label`}
          className={cn("h-6 w-11 [&>span]:h-5 [&>span]:w-5", checked && "bg-up-mesh [&>span]:translate-x-5")}
          data-testid={id}
        />
      </span>
    </div>
  );
}

function Fact({ label, value, problem, testid }: { label: string; value: string; problem: boolean; testid: string }) {
  return (
    <div className="grid grid-cols-[9.5rem_1fr] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0", problem && "text-destructive")} data-testid={testid}>
        {value}
      </dd>
    </div>
  );
}
