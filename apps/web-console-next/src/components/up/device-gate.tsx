"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { AppWindow, HardDrive, Link2, Loader2, MonitorSmartphone, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { brandName } from "@/lib/app-config";
import { useSession } from "@/lib/session";
import {
  formatLinkQrPayload,
  generateLinkKeyPair,
  unwrapIdentityFromLink,
  type EphemeralLinkKeyPair,
} from "@/lib/up/device-link";
import { thisDeviceName } from "@/lib/up/device-name";
import type { DeviceState, StartingStep } from "@/lib/up/device-session";
import { encodeQr, qrPath } from "@/lib/up/qr";
import { useDevice } from "./device-provider";
import { UpMark } from "./up-mark";
import { useWorkspace } from "./workspace-context";

const STEP_TEXT: Record<StartingStep, string> = {
  get opening() { return t("deviceGate.openingYourKeys"); },
  get checking() { return t("deviceGate.checkingThisBrowser"); },
  get generating() { return t("deviceGate.creatingYourKeys"); },
  get registering() { return t("deviceGate.registeringThisBrowser"); },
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
          title={t("deviceGate.thisWindowCantKeepYourKeys")}
          actions={
            <>
              <Button onClick={() => void session?.retry()}>{t("common.tryAgain")}</Button>
              <Button variant="ghost" onClick={signOut}>
                {t("common.signOut")}
              </Button>
            </>
          }
        >
          <p>
            {t("deviceGate.upKeepsYourEncryptionKeysAnd")}
          </p>
          <p>{t("deviceGate.openUpInAnOrdinaryWindow")}</p>
        </Screen>
      ) : state.status === "locked" ? (
        <Screen
          icon={<AppWindow className="h-6 w-6" />}
          title={state.displaced ? t("deviceGate.upMovedToAnotherTab") : t("deviceGate.upIsOpenInAnotherTab")}
          actions={
            <Button data-testid="use-here" onClick={() => void session?.useHere()}>
              {t("deviceGate.useHere")}
            </Button>
          }
        >
          <p>
            {state.displaced ? t("deviceGate.oneTabDisplaced") : t("deviceGate.oneTab")}
          </p>
        </Screen>
      ) : state.status === "identity_mismatch" ? (
        <LinkDeviceScreen
          onStartOver={() => setConfirmStartOver(true)}
          onSignOut={signOut}
        />
      ) : state.status === "revoked" ? (
        <Screen
          icon={<ShieldAlert className="h-6 w-6" />}
          title={t("deviceGate.thisBrowserWasSignedOut")}
          actions={
            <>
              <Button data-testid="register-again" onClick={() => void session?.registerAgain()}>
                {t("deviceGate.registerThisBrowserAgain")}
              </Button>
              <Button variant="ghost" onClick={signOut}>
                {t("common.signOut")}
              </Button>
            </>
          }
        >
          <p>
            {t("deviceGate.itIsNoLongerOneOf")}
          </p>
          <p>{t("deviceGate.registeringAgainMakesThisBrowserA")}</p>
        </Screen>
      ) : state.status === "device_limit" ? (
        <Screen
          icon={<TriangleAlert className="h-6 w-6" />}
          title={t("deviceGate.youHaveTooManyDevices")}
          actions={
            <>
              <Button onClick={() => void session?.retry()}>{t("common.tryAgain")}</Button>
              <Button variant="ghost" onClick={signOut}>
                {t("common.signOut")}
              </Button>
            </>
          }
        >
          <p>
            {t("deviceGate.youAreSignedInOnThe")}
          </p>
        </Screen>
      ) : (
        <Screen
          icon={<TriangleAlert className="h-6 w-6" />}
          title={t("deviceGate.couldntSetUpThisBrowser")}
          actions={
            <>
              <Button onClick={() => void session?.retry()}>{t("common.tryAgain")}</Button>
              <Button variant="ghost" onClick={signOut}>
                {t("common.signOut")}
              </Button>
            </>
          }
        >
          <p>{state.status === "error" ? state.message : t("deviceGate.somethingWentWrong")}</p>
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
        title={t("deviceGate.startOverOnThisBrowser")}
        description={
          <>
            {t("deviceGate.yourOtherDevicesWillBeSigned")}
          </>
        }
        confirmLabel={t("deviceGate.startOver")}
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
  const text = state.status === "starting" ? STEP_TEXT[state.step] : t("deviceGate.signingOut");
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
      <h1 className="text-lg font-semibold tracking-tight">{t("deviceGate.thisBrowserIsNowYourDevice")}</h1>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-muted-foreground">
        <p>{t("deviceGate.yourEncryptionKeysWereMadeHere")}</p>
        <OnlyCopyWarning />
        <p data-testid="storage-persistence">
          {persisted
            ? t("deviceGate.thisBrowserHasAgreedToKeep")
            : t("deviceGate.thisBrowserHasNotPromisedTo")}
        </p>
      </div>
      <div className="mt-5">
        <Button data-testid="first-run-continue" onClick={onContinue}>
          {t("deviceGate.continue")}
        </Button>
      </div>
    </div>
  );
}

/** The one sentence the design asks to be said plainly (§3.4). */
export function OnlyCopyWarning({ className }: { className?: string }) {
  return (
    <p className={className ?? "font-medium text-foreground"} data-testid="only-copy-warning">
      {t("deviceGate.untilYouLinkASecondDevice")}
    </p>
  );
}

/**
 * Shown on `identity_mismatch` (UP4): offers linking this browser to an
 * existing device via QR code / 8-character code, or starting over with new keys.
 */
function LinkDeviceScreen({
  onStartOver,
  onSignOut,
}: {
  onStartOver: () => void;
  onSignOut: () => void;
}) {
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { session } = useDevice();
  const [linking, setLinking] = React.useState<{
    code: string;
    expiresAt: string;
    keyPair: EphemeralLinkKeyPair;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const startLinking = async () => {
    setBusy(true);
    setError(null);
    try {
      const keyPair = await generateLinkKeyPair();
      const { link } = await client.messaging.createDeviceLink(org.id, {
        ephemeralPublicKey: keyPair.publicKeyBase64,
        deviceName: thisDeviceName(),
      });
      setLinking({ code: link.code, expiresAt: link.expiresAt, keyPair });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("deviceGate.couldNotStartDeviceLinking"));
    } finally {
      setBusy(false);
    }
  };

  // Poll until an existing device approves the link, then unwrap and register.
  React.useEffect(() => {
    if (!linking || !session) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const { link } = await client.messaging.getDeviceLink(org.id, linking.code);
        if (cancelled) return;
        if (link.status === "approved" && link.approverEphemeralPublicKey && link.wrappedIdentity) {
          const identityKeyPair = await unwrapIdentityFromLink({
            privateKey: linking.keyPair.privateKey,
            approverPublicKeyBase64: link.approverEphemeralPublicKey,
            wrappedIdentityBase64: link.wrappedIdentity,
            orgId: org.id,
            userId: user.id,
            code: linking.code,
          });
          if (cancelled) return;
          void client.messaging.deleteDeviceLink(org.id, linking.code).catch(() => undefined);
          await session.linkWithIdentity(identityKeyPair);
          return;
        }
      } catch (cause) {
        if (cancelled) return;
        const status = cause && typeof cause === "object" && "status" in cause ? (cause as { status: number }).status : 0;
        if (status === 404) {
          setLinking(null);
          setError(t("deviceGate.thatLinkingCodeExpiredGenerateA"));
          return;
        }
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 1500);
    };
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => void poll(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [linking, session, client, org.id, user.id]);

  const qr = React.useMemo(() => {
    if (!linking) return null;
    try {
      return encodeQr(new TextEncoder().encode(formatLinkQrPayload(linking.code)));
    } catch {
      return null;
    }
  }, [linking]);

  if (linking) {
    return (
      <Screen
        icon={<Link2 className="h-6 w-6" />}
        title={t("deviceGate.linkThisBrowser")}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                void client.messaging.deleteDeviceLink(org.id, linking.code).catch(() => undefined);
                setLinking(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="ghost" onClick={onSignOut}>
              {t("common.signOut")}
            </Button>
          </>
        }
      >
        <p>
          {rich("deviceGate.enterThisCode", { b: (words) => <strong>{words}</strong> })}
        </p>
        <div className="my-4 flex flex-col items-center gap-3">
          {qr && (
            <svg
              viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
              className="h-44 w-44 rounded-lg bg-white p-1 shadow-sm"
              shapeRendering="crispEdges"
              role="img"
              aria-label={t("deviceGate.deviceLinkingQrCode")}
              data-testid="link-qr"
            >
              <path d={qrPath(qr)} fill="#000" />
            </svg>
          )}
          <div
            className="rounded-xl border bg-up-row px-5 py-2.5 font-mono text-2xl font-semibold tracking-widest text-foreground select-all"
            data-testid="link-code"
          >
            {linking.code}
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {t("deviceGate.waitingForApproval")}
          </p>
        </div>
      </Screen>
    );
  }

  return (
    <Screen
      icon={<MonitorSmartphone className="h-6 w-6" />}
      title={t("deviceGate.youAlreadyUseUpSomewhereElse")}
      actions={
        <>
          <Button data-testid="start-link" loading={busy} onClick={() => void startLinking()}>
            <Link2 className="h-4 w-4" /> {t("deviceGate.linkThisBrowser")}
          </Button>
          <Button variant="destructive" data-testid="start-over" onClick={onStartOver}>
            {t("deviceGate.startOverOnThisBrowser2")}
          </Button>
          <Button variant="ghost" onClick={onSignOut}>
            {t("common.signOut")}
          </Button>
        </>
      }
    >
      <p>
        {t("deviceGate.thisWorkspaceAlreadyHasADevice")}
      </p>
      <p>
        {t("deviceGate.orStartOverHereThisBrowser")}
      </p>
      {error && (
        <p className="text-xs text-destructive" role="alert" data-testid="link-error">
          {error}
        </p>
      )}
    </Screen>
  );
}
