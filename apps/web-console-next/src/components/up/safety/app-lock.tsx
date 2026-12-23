"use client";

/**
 * App lock, on screen (up-safety SF-3): the gate that covers Up until its
 * owner is confirmed, the lock screen, and the panel in Settings → Privacy.
 * The rules are in `lib/up/safety/app-lock.ts`.
 *
 * While locked, Up keeps running underneath (messages are still received, a
 * call is not cut off) but nothing of it is visible or reachable: the page's
 * `<body>` is marked, and one rule in globals.css hides every child of it
 * but the lock screen, which also covers pop-ups, sheets and toasts that are
 * drawn outside the app's own tree.
 */

import * as React from "react";
import { createPortal } from "react-dom";
import { LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { panicWipe } from "@/lib/up/panic-wipe";
import {
  LOCK_DELAYS,
  LOCK_OFF,
  NO_TRIES,
  afterWrongTry,
  checkPasscode,
  lockDelayLabel,
  makeVerifier,
  noteAway,
  passcodeProblem,
  readAwaySince,
  readHeld,
  readLockSettings,
  readTries,
  shouldLock,
  waitLeftMs,
  writeHeld,
  writeLockSettings,
  writeTries,
  type LockDelay,
  type LockSettings,
} from "@/lib/up/safety/app-lock";
import { lockKindLabel, nativeLockPlugin, type LockAvailability, type UpLockPlugin } from "@/lib/up/safety/lock-plugin";
import { upPlatform } from "@/lib/up/platform";
import { UpMark } from "../up-mark";

interface LockCtx {
  userId: string;
  native: boolean;
  settings: LockSettings;
  /** Native only: what the system's prompt can use; null until asked. */
  availability: LockAvailability | null;
  save(next: LockSettings): void;
  /** Ask the owner to prove it is them, without locking the screen (to turn the lock off or change it). */
  confirm(reason: string, passcode?: string): Promise<boolean>;
  lockNow(): void;
}

const Ctx = React.createContext<LockCtx | null>(null);

export function useAppLock(): LockCtx | null {
  return React.useContext(Ctx);
}

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

/**
 * Wraps the signed-in app. Decides on the first render whether Up starts
 * locked, locks again when it has been away long enough, and holds the lock
 * screen. Renders its children always.
 */
export function AppLockGate({ userId, children }: { userId: string; children: React.ReactNode }) {
  const native = React.useMemo(() => upPlatform() !== "web", []);
  const [settings, setSettings] = React.useState<LockSettings>(() => {
    const store = storage();
    return store ? readLockSettings(store, userId) : LOCK_OFF;
  });
  // Decided before anything is painted: a cold start with the lock on begins locked (see shouldLock).
  const [locked, setLockedState] = React.useState<boolean>(() => {
    const store = storage();
    if (!store) return false;
    const now = readLockSettings(store, userId);
    // Locked when it was closed is locked when it opens, whatever the delay.
    return now.enabled && (readHeld(store, userId) || shouldLock(now, readAwaySince(store, userId), Date.now()));
  });
  const setLocked = React.useCallback(
    (next: boolean) => {
      const store = storage();
      if (store) writeHeld(store, userId, next);
      setLockedState(next);
    },
    [userId],
  );
  // A start that begins locked notes it, so a reload before unlocking stays locked.
  React.useEffect(() => {
    const store = storage();
    if (locked && store) writeHeld(store, userId, true);
  }, [locked, userId]);
  const [plugin, setPlugin] = React.useState<UpLockPlugin | null>(null);
  const [availability, setAvailability] = React.useState<LockAvailability | null>(null);

  React.useEffect(() => {
    if (!native) return;
    let cancelled = false;
    void nativeLockPlugin().then(async (found) => {
      if (cancelled || !found) return;
      setPlugin(found);
      setAvailability(await found.available());
    });
    return () => {
      cancelled = true;
    };
  }, [native]);

  // The mark on <body> that hides everything but the lock screen (globals.css), set before paint.
  React.useLayoutEffect(() => {
    if (locked) document.body.dataset.upLocked = "true";
    else delete document.body.dataset.upLocked;
    return () => {
      delete document.body.dataset.upLocked;
    };
  }, [locked]);

  // Leaving notes the time; coming back locks if it has been long enough. "At once" locks as it leaves.
  React.useEffect(() => {
    if (!settings.enabled) return;
    const store = storage();
    if (!store) return;
    const onChange = () => {
      const now = Date.now();
      if (document.visibilityState === "hidden") {
        noteAway(store, userId, now);
        if (settings.delayMinutes === 0) setLocked(true);
      } else if (shouldLock(settings, readAwaySince(store, userId), now)) {
        setLocked(true);
      }
    };
    const onLeave = () => noteAway(store, userId, Date.now());
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("pagehide", onLeave);
    };
  }, [settings, userId, setLocked]);

  const save = React.useCallback(
    (next: LockSettings) => {
      const store = storage();
      if (store) writeLockSettings(store, userId, next);
      setSettings(next.enabled ? next : LOCK_OFF);
      if (!next.enabled) setLocked(false);
    },
    [userId, setLocked],
  );

  const confirm = React.useCallback(
    async (reason: string, passcode?: string): Promise<boolean> => {
      if (native) return plugin ? (await plugin.authenticate({ reason })).ok : false;
      return settings.verifier && passcode !== undefined ? checkPasscode(passcode, settings.verifier) : false;
    },
    [native, plugin, settings.verifier],
  );

  const unlocked = React.useCallback(() => {
    const store = storage();
    // Back in use: the note of having been away is spent.
    if (store) noteAway(store, userId, Date.now());
    setLocked(false);
  }, [userId, setLocked]);

  const value = React.useMemo<LockCtx>(
    () => ({ userId, native, settings, availability, save, confirm, lockNow: () => settings.enabled && setLocked(true) }),
    [userId, native, settings, availability, save, confirm, setLocked],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {locked && settings.enabled && <LockScreen userId={userId} native={native} plugin={plugin} settings={settings} onUnlocked={unlocked} />}
    </Ctx.Provider>
  );
}

function LockScreen({
  userId,
  native,
  plugin,
  settings,
  onUnlocked,
}: {
  userId: string;
  native: boolean;
  plugin: UpLockPlugin | null;
  settings: LockSettings;
  onUnlocked: () => void;
}) {
  const [passcode, setPasscode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [tries, setTries] = React.useState(() => {
    const store = storage();
    return store ? readTries(store, userId) : NO_TRIES;
  });
  const [now, setNow] = React.useState(() => Date.now());
  const [wiping, setWiping] = React.useState<"no" | "armed" | "going">("no");
  const asked = React.useRef(false);

  const waitMs = waitLeftMs(tries, now);
  React.useEffect(() => {
    if (waitMs <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitMs]);

  const askSystem = React.useCallback(async () => {
    if (!plugin) return;
    setBusy(true);
    setProblem(null);
    const { ok } = await plugin.authenticate({ reason: "Unlock Up" });
    setBusy(false);
    if (ok) onUnlocked();
    else setProblem("Up is still locked.");
  }, [plugin, onUnlocked]);

  // In the native apps the system's prompt comes up by itself, once, when the lock screen shows.
  React.useEffect(() => {
    if (!native || !plugin || asked.current || document.visibilityState === "hidden") return;
    asked.current = true;
    void askSystem();
  }, [native, plugin, askSystem]);

  const tryPasscode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || waitMs > 0 || !settings.verifier || passcode.length === 0) return;
    setBusy(true);
    const ok = await checkPasscode(passcode, settings.verifier);
    setBusy(false);
    const store = storage();
    if (ok) {
      if (store) writeTries(store, userId, NO_TRIES);
      onUnlocked();
      return;
    }
    const next = afterWrongTry(tries, Date.now());
    if (store) writeTries(store, userId, next);
    setTries(next);
    setNow(Date.now());
    setPasscode("");
    setProblem("That is not the passcode.");
  };

  const screen = (
    <div
      data-up-lock-screen=""
      data-testid="lock-screen"
      role="dialog"
      aria-modal="true"
      aria-label="Up is locked"
      className="fixed inset-0 z-[1000] flex flex-col items-center justify-center gap-5 bg-background px-6 pb-safe pt-safe text-center text-foreground"
    >
      <UpMark className="h-14 w-14" />
      <div>
        <h1 className="flex items-center justify-center gap-2 text-lg font-semibold">
          <LockKeyhole className="h-4 w-4" aria-hidden /> Up is locked
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{native ? "Confirm it is you to open Up." : "Enter your passcode to open Up."}</p>
      </div>

      {native ? (
        <Button onClick={() => void askSystem()} disabled={busy || !plugin} data-testid="lock-unlock">
          {busy ? "Waiting…" : "Unlock"}
        </Button>
      ) : (
        <form onSubmit={(event) => void tryPasscode(event)} className="flex w-full max-w-xs flex-col gap-3">
          <input
            data-testid="lock-passcode"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            aria-label="Passcode"
            value={passcode}
            disabled={waitMs > 0}
            onChange={(event) => {
              setPasscode(event.target.value.replace(/\D/g, ""));
              setProblem(null);
            }}
            className="h-11 w-full rounded-lg border bg-background px-3 text-center text-lg tracking-[0.3em] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          />
          <Button type="submit" disabled={busy || waitMs > 0 || passcode.length === 0} data-testid="lock-unlock">
            {busy ? "Checking…" : "Unlock"}
          </Button>
        </form>
      )}

      <p className="min-h-5 text-sm text-destructive" role="alert" data-testid="lock-problem">
        {waitMs > 0 ? `Too many wrong tries. Try again in ${Math.ceil(waitMs / 1000)} seconds.` : (problem ?? "")}
      </p>

      <div className="mt-4 max-w-xs text-xs text-muted-foreground">
        {wiping === "no" ? (
          <button
            type="button"
            className="rounded font-medium text-destructive outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="lock-wipe"
            onClick={() => setWiping("armed")}
          >
            Wipe this device…
          </button>
        ) : (
          <div className="space-y-2">
            <p>
              Deletes your keys and every message from this device and signs it out. It does not need the lock to be opened, and it
              cannot be undone.
            </p>
            <div className="flex justify-center gap-2">
              <Button
                variant="destructive"
                size="sm"
                disabled={wiping === "going"}
                data-testid="lock-wipe-confirm"
                onClick={() => {
                  setWiping("going");
                  void panicWipe().then(() => window.location.replace("/login"));
                }}
              >
                {wiping === "going" ? "Wiping…" : "Wipe everything now"}
              </Button>
              <Button variant="ghost" size="sm" disabled={wiping === "going"} onClick={() => setWiping("no")}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
  return createPortal(screen, document.body);
}

// -- Settings → Privacy → App lock ------------------------------------------------

/** The panel's body: on or off, when it locks, and (on the web) the passcode. */
export function AppLockSettings() {
  const lock = useAppLock();
  const { toast } = useToast();
  const [dialog, setDialog] = React.useState<"none" | "set" | "change" | "off">("none");

  if (!lock) return null;
  const { settings, native, availability } = lock;
  const cannot = native && availability !== null && !availability.available;

  const turnOnNative = async () => {
    if (!(await lock.confirm("Turn on app lock"))) {
      toast({ kind: "error", title: "App lock was not turned on", description: "The phone did not confirm it is you." });
      return;
    }
    lock.save({ enabled: true, delayMinutes: settings.delayMinutes });
  };
  const turnOffNative = async () => {
    if (!(await lock.confirm("Turn off app lock"))) {
      toast({ kind: "error", title: "App lock is still on", description: "The phone did not confirm it is you." });
      return;
    }
    lock.save(LOCK_OFF);
  };

  return (
    <div data-testid="app-lock-settings" data-enabled={settings.enabled ? "true" : "false"}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{settings.enabled ? "On" : "Off"}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {native
              ? `Up asks for ${lockKindLabel(availability?.kind ?? "biometric")} before it shows anything.`
              : "Up asks for a passcode before it shows anything in this browser."}{" "}
            It locks the screen; your messages on this device are encrypted either way.
          </p>
          {cannot && (
            <p className="mt-1 text-xs text-destructive" data-testid="app-lock-unavailable">
              This phone has no screen lock. Set one in the phone&apos;s settings to use app lock.
            </p>
          )}
        </div>
        <Switch
          data-testid="app-lock-switch"
          aria-label="App lock"
          checked={settings.enabled}
          disabled={cannot === true || (native && availability === null)}
          onCheckedChange={(on) => {
            if (native) void (on ? turnOnNative() : turnOffNative());
            else setDialog(on ? "set" : "off");
          }}
        />
      </div>

      {settings.enabled && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <label htmlFor="app-lock-delay" className="text-sm">
            Lock
          </label>
          <select
            id="app-lock-delay"
            data-testid="app-lock-delay"
            value={String(settings.delayMinutes)}
            onChange={(event) => lock.save({ ...settings, delayMinutes: Number(event.target.value) as LockDelay })}
            className="h-9 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {LOCK_DELAYS.map((minutes) => (
              <option key={minutes} value={String(minutes)}>
                {minutes === 0 ? "At once, when I leave Up" : `${lockDelayLabel(minutes)} away`}
              </option>
            ))}
          </select>
        </div>
      )}

      {settings.enabled && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" data-testid="app-lock-now" onClick={() => lock.lockNow()}>
            Lock now
          </Button>
          {!native && (
            <Button size="sm" variant="outline" data-testid="app-lock-change" onClick={() => setDialog("change")}>
              Change passcode
            </Button>
          )}
        </div>
      )}

      {!native && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          If you forget the passcode there is no way to recover it: wipe this browser from the lock screen and link it again.
        </p>
      )}

      {dialog !== "none" && <PasscodeDialog mode={dialog} onClose={() => setDialog("none")} />}
    </div>
  );
}

function PasscodeDialog({ mode, onClose }: { mode: "set" | "change" | "off"; onClose: () => void }) {
  const lock = useAppLock()!;
  const [current, setCurrent] = React.useState("");
  const [first, setFirst] = React.useState("");
  const [second, setSecond] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const digits = (value: string) => value.replace(/\D/g, "");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setProblem(null);
    setBusy(true);
    try {
      if (mode !== "set" && !(await lock.confirm("", current))) {
        setProblem("That is not the current passcode.");
        return;
      }
      if (mode === "off") {
        lock.save(LOCK_OFF);
        onClose();
        return;
      }
      const bad = passcodeProblem(first);
      if (bad) return setProblem(bad);
      if (first !== second) return setProblem("The two passcodes are not the same.");
      lock.save({ enabled: true, delayMinutes: lock.settings.delayMinutes, verifier: await makeVerifier(first) });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const field = (id: string, label: string, value: string, set: (v: string) => void, focus = false) => (
    <label className="block text-sm" htmlFor={id}>
      {label}
      <input
        id={id}
        data-testid={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus={focus}
        value={value}
        onChange={(event) => set(digits(event.target.value))}
        className="mt-1 h-10 w-full rounded-lg border bg-background px-3 text-center tracking-[0.3em] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </label>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent data-testid="app-lock-dialog">
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          <DialogHeader>
            <DialogTitle>{mode === "set" ? "Choose a passcode" : mode === "change" ? "Change the passcode" : "Turn off app lock"}</DialogTitle>
            <DialogDescription>
              {mode === "off"
                ? "Enter the passcode to turn the lock off."
                : "Six digits or more. Up will ask for it before showing anything in this browser. It cannot be recovered if you forget it."}
            </DialogDescription>
          </DialogHeader>
          {mode !== "set" && field("app-lock-current", "Current passcode", current, setCurrent, true)}
          {mode !== "off" && field("app-lock-new", mode === "set" ? "Passcode" : "New passcode", first, setFirst, mode === "set")}
          {mode !== "off" && field("app-lock-repeat", "Once more", second, setSecond)}
          <p className="min-h-5 text-sm text-destructive" role="alert" data-testid="app-lock-dialog-problem">
            {problem ?? ""}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy} data-testid="app-lock-dialog-save">
              {busy ? "Checking…" : mode === "off" ? "Turn off" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
