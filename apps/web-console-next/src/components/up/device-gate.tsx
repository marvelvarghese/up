"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AppWindow, HardDrive, Loader2, MonitorSmartphone, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { brandName } from "@/lib/app-config";
import { useSession } from "@/lib/session";
import type { DeviceState, StartingStep } from "@/lib/up/device-session";
import { useDevice } from "./device-provider";
import { UpMark } from "./up-mark";

const STEP_TEXT: Record<StartingStep, string> = {
  opening: "Opening your keys…",
  checking: "Checking this browser…",
  generating: "Creating your keys…",
  registering: "Registering this browser…",
};

/**
 * Stands between sign-in and the messenger until this browser is a device:
 * the messenger renders only in `ready`, after the first-run notice. Every
 * other state is a screen that says what is wrong and what the member can do.
 */
export function DeviceGate({ children }: { children: React.ReactNode }) {
  const { state, session } = useDevice();
  const { setToken } = useSession();
  const router = useRouter();
  const [confirmStartOver, setConfirmStartOver] = React.useState(false);

  const signOut = React.useCallback(() => {
    setToken(null);
    router.replace("/login");
  }, [router, setToken]);

  // The device was signed out here (keys deleted): the account session ends too.
  React.useEffect(() => {
    if (state.status === "signed_out") signOut();
  }, [state.status, signOut]);

  if (state.status === "ready" && !state.firstRun) return <>{children}</>;

  return (
    <Frame status={state.status}>
      {state.status === "starting" || state.status === "signed_out" ? (
        <Starting state={state} />
      ) : state.status === "ready" ? (
        <FirstRunNotice persisted={state.persisted} onContinue={() => void session?.acknowledgeNotice()} />
      ) : state.status === "no_storage" ? (
        <Screen
          icon={<HardDrive className="h-6 w-6" />}
          title="This window can't keep your keys"
          actions={
            <>
              <Button onClick={() => void session?.retry()}>Try again</Button>
              <Button variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        >
          <p>
            Up keeps your encryption keys and messages in this browser&apos;s own storage. This window won&apos;t let
            it: private windows and browsers set to block site data often don&apos;t.
          </p>
          <p>Open Up in an ordinary window, or allow site data for this site, and try again.</p>
        </Screen>
      ) : state.status === "locked" ? (
        <Screen
          icon={<AppWindow className="h-6 w-6" />}
          title={state.displaced ? "Up moved to another tab" : "Up is open in another tab"}
          actions={
            <Button data-testid="use-here" onClick={() => void session?.useHere()}>
              Use here
            </Button>
          }
        >
          <p>
            Your keys can be used by one tab at a time. {state.displaced ? "You chose to use Up in another tab." : "Close the other tab, or carry on in this one."}
          </p>
        </Screen>
      ) : state.status === "identity_mismatch" ? (
        <Screen
          icon={<MonitorSmartphone className="h-6 w-6" />}
          title="You already use Up somewhere else"
          actions={
            <>
              <Button variant="destructive" data-testid="start-over" onClick={() => setConfirmStartOver(true)}>
                Start over on this browser
              </Button>
              <Button variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        >
          <p>
            This workspace already has a device for you, in another browser or on another computer, with its own keys.
            Linking a second device to it is not built yet, so this browser cannot join it.
          </p>
          <p>
            You can keep using Up where you already do. Or start over here: this browser gets new keys and becomes your
            only device.
          </p>
        </Screen>
      ) : state.status === "revoked" ? (
        <Screen
          icon={<ShieldAlert className="h-6 w-6" />}
          title="This browser was signed out"
          actions={
            <>
              <Button data-testid="register-again" onClick={() => void session?.registerAgain()}>
                Register this browser again
              </Button>
              <Button variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        >
          <p>
            It is no longer one of your devices in this workspace. It was signed out from your device list, or you
            started over in another browser.
          </p>
          <p>Registering again makes this browser a device with fresh prekeys.</p>
        </Screen>
      ) : state.status === "device_limit" ? (
        <Screen
          icon={<TriangleAlert className="h-6 w-6" />}
          title="You have too many devices"
          actions={
            <>
              <Button onClick={() => void session?.retry()}>Try again</Button>
              <Button variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        >
          <p>
            You are signed in on the most devices a workspace allows. Sign one out from Settings → Devices on a device
            you still use, then try again.
          </p>
        </Screen>
      ) : (
        <Screen
          icon={<TriangleAlert className="h-6 w-6" />}
          title="Couldn't set up this browser"
          actions={
            <>
              <Button onClick={() => void session?.retry()}>Try again</Button>
              <Button variant="ghost" onClick={signOut}>
                Sign out
              </Button>
            </>
          }
        >
          <p>{state.status === "error" ? state.message : "Something went wrong."}</p>
          {state.status === "error" && (
            <p className="font-mono text-[11px] text-muted-foreground/80" data-testid="device-error-code">
              {state.code}
            </p>
          )}
        </Screen>
      )}

      <ConfirmDialog
        open={confirmStartOver}
        onOpenChange={setConfirmStartOver}
        title="Start over on this browser?"
        description={
          <>
            Your other devices will be signed out of this workspace, and the messages on them can no longer be read
            there. People you chat with will see that your safety number changed. This cannot be undone.
          </>
        }
        confirmLabel="Start over"
        onConfirm={() => session?.startOver()}
      />
    </Frame>
  );
}

function Frame({ status, children }: { status: DeviceState["status"]; children: React.ReactNode }) {
  return (
    <div
      className="grid min-h-dvh place-items-center bg-up-thread px-4 py-10"
      data-testid="device-state"
      data-status={status}
    >
      <div className="w-full max-w-md">
        {status !== "starting" && status !== "signed_out" && (
          <div className="mb-4 flex items-center gap-2.5 px-1">
            <UpMark className="h-7 w-7" />
            <span className="text-sm font-semibold tracking-tight">{brandName()}</span>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function Starting({ state }: { state: DeviceState }) {
  const text = state.status === "starting" ? STEP_TEXT[state.step] : "Signing out…";
  return (
    <div className="flex flex-col items-center gap-4 text-center" role="status" aria-live="polite">
      <UpMark className="h-12 w-12" />
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {text}
      </div>
    </div>
  );
}

function Screen({
  icon,
  title,
  children,
  actions,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  actions: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border bg-card p-6 shadow-sm">
      <div className="mb-4 grid h-11 w-11 place-items-center rounded-full bg-up-accent-soft text-up-accent">{icon}</div>
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
      <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}

/**
 * The first-run notice: shown once, after this browser registers. The same
 * words stay in Settings → Devices for as long as they are true.
 */
function FirstRunNotice({ persisted, onContinue }: { persisted: boolean; onContinue: () => void }) {
  return (
    <div className="rounded-2xl border bg-card p-6 shadow-sm" data-testid="first-run-notice">
      <div className="mb-4 grid h-11 w-11 place-items-center rounded-full bg-up-accent-soft text-up-accent">
        <ShieldCheck className="h-6 w-6" />
      </div>
      <h1 className="text-lg font-semibold tracking-tight">This browser is now your device</h1>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-muted-foreground">
        <p>Your encryption keys were made here, and they never leave this browser.</p>
        <OnlyCopyWarning />
        <p data-testid="storage-persistence">
          {persisted
            ? "This browser has agreed to keep Up's data until you remove it."
            : "This browser has not promised to keep Up's data: it may clear it when the device runs short of space."}
        </p>
      </div>
      <div className="mt-5">
        <Button data-testid="first-run-continue" onClick={onContinue}>
          Continue
        </Button>
      </div>
    </div>
  );
}

/** The one sentence the design asks to be said plainly (§3.4). */
export function OnlyCopyWarning({ className }: { className?: string }) {
  return (
    <p className={className ?? "font-medium text-foreground"} data-testid="only-copy-warning">
      Until you link a second device, this browser is the only copy of your keys and your messages. If its data is
      cleared, or you sign this device out, they are gone. Nobody can restore them, including us.
    </p>
  );
}
