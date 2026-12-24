"use client";

import { useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import type { SignInMethod } from "@saas/contracts/auth";
import { CodeStep, PhoneStep } from "@/components/auth/steps";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { countries as allCountries, guessCountry, parsePhone, phoneErrorMessage } from "@/lib/auth/phone";
import { RESEND_AFTER_SECONDS, emptyCode, secondsLeft, visibleDebugCode } from "@/lib/auth/sign-in";
import { UpMark } from "./up-mark";

const offline = () => t("common.couldntReachUpCheckYourConnection");

/** Ticks once a second while `active`, so the resend countdown re-renders. */
function useNow(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * Add a verified mobile number to the signed-in account (up-phone PH-4): the
 * number, then the texted code. The same steps as sign-in, against
 * `/v1/auth/phone/add/*`. Used by the gate below and by Settings.
 */
export function AddNumberFlow({
  onAdded,
  onCancel,
  cancelLabel,
}: {
  onAdded: (phone: string) => void;
  /** null: no way out (phone-only environments). */
  onCancel: (() => void) | null;
  cancelLabel?: string;
}) {
  const { client, target, deployEnv } = useSession();
  const language = useLanguage();
  // The names are in the app's language, so the list is made again when it changes.
  const countryList = React.useMemo(() => allCountries(), [language]);
  const [step, setStep] = React.useState<"phone" | "code">("phone");
  const [country, setCountry] = React.useState("US");
  React.useEffect(() => setCountry(guessCountry(navigator.languages ?? [navigator.language])), []);
  const [number, setNumber] = React.useState("");
  const [display, setDisplay] = React.useState("");
  const [phoneError, setPhoneError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [challengeId, setChallengeId] = React.useState<string | null>(null);
  const [sentAt, setSentAt] = React.useState(0);
  const [digits, setDigits] = React.useState<string[]>(emptyCode);
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [verifying, setVerifying] = React.useState(false);
  const [debugCode, setDebugCode] = React.useState<string | null>(null);
  const now = useNow(step === "code");

  const send = async (): Promise<string | null> => {
    const parsed = parsePhone(country, number);
    if ("problem" in parsed) return parsed.problem;
    const r = await wrap(() => client.auth.phoneAddStart({ phone: parsed.e164 }));
    if (!r.ok) {
      if (r.error.code === "network_error") return offline();
      const retry = r.error.details?.["retryAfterSeconds"];
      return phoneErrorMessage(r.error.code, typeof retry === "number" ? retry : undefined);
    }
    setDisplay(parsed.display);
    setChallengeId(r.data.challengeId);
    setDebugCode(visibleDebugCode(r.data.delivery.code, deployEnv ?? target.name));
    setSentAt(Date.now());
    setDigits(emptyCode());
    return null;
  };

  const submitNumber = async () => {
    if (busy) return;
    setBusy(true);
    const failed = await send();
    setBusy(false);
    if (failed) return setPhoneError(failed);
    setCodeError(null);
    setNotice(null);
    setStep("code");
  };

  const verify = async (code: string) => {
    if (!challengeId || verifying) return;
    setVerifying(true);
    setCodeError(null);
    const r = await wrap(() => client.auth.phoneAddVerify({ challengeId, code }));
    setVerifying(false);
    if (!r.ok) {
      setCodeError(r.error.code === "network_error" ? offline() : phoneErrorMessage(r.error.code));
      setDigits(emptyCode());
      return;
    }
    onAdded(r.data.phone);
  };

  if (step === "code") {
    return (
      <CodeStep
        email={display}
        kind="phone"
        digits={digits}
        onDigits={(next) => {
          setDigits(next);
          if (codeError) setCodeError(null);
        }}
        onComplete={(code) => void verify(code)}
        onWrongEmail={() => setStep("phone")}
        onResend={() =>
          void send().then((failed) => (failed ? setCodeError(failed) : setNotice(t("addNumber.weSentANewCodeTo", { to: display }))))
        }
        resendIn={secondsLeft(sentAt, now, RESEND_AFTER_SECONDS)}
        resending={false}
        verifying={verifying}
        error={codeError}
        notice={notice}
        debugCode={debugCode}
        onDismissDebug={() => setDebugCode(null)}
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col" data-testid="add-number">
      <PhoneStep
        countries={countryList}
        country={country}
        onCountryChange={(iso) => {
          setCountry(iso);
          setPhoneError(null);
        }}
        number={number}
        onNumberChange={(value) => {
          setNumber(value);
          setPhoneError(null);
        }}
        onSubmit={() => void submitNumber()}
        {...(onCancel ? { onBack: onCancel } : {})}
        busy={busy}
        error={phoneError}
        onUseEmail={null}
      />
      {onCancel && (
        <p className="pb-6 text-center text-sm">
          <button
            type="button"
            onClick={onCancel}
            className="rounded font-medium text-muted-foreground underline-offset-4 hover:underline"
            data-testid="add-number-skip"
          >
            {cancelLabel ?? t("addNumber.notNow")}
          </button>
        </p>
      )}
    </div>
  );
}

const SKIP_KEY = "up.phone.add.skipped";

/**
 * Up signs people in by their number (up-phone). An account with no number
 * is asked for one after it signs in; while this environment still offers
 * email sign-in the question can wait until the next session ("Not now").
 */
export function AddNumberGate({
  phones,
  userId,
  onAdded,
  children,
}: {
  /** The account's numbers; undefined when the server didn't say (older servers): no gate. */
  phones: string[] | undefined;
  userId: string;
  onAdded: () => void;
  children: React.ReactNode;
}) {
  const { client } = useSession();
  const [methods, setMethods] = React.useState<SignInMethod[] | null>(null);
  const [skipped, setSkipped] = React.useState(false);
  const needed = phones !== undefined && phones.length === 0;

  React.useEffect(() => {
    if (!needed) return;
    setSkipped(window.sessionStorage.getItem(SKIP_KEY) === userId);
    let cancelled = false;
    void wrap(() => client.auth.signInMethods()).then((r) => {
      if (!cancelled) setMethods(r.ok ? r.data.methods : ["phone", "email", "oauth"]);
    });
    return () => {
      cancelled = true;
    };
  }, [client, needed, userId]);

  if (!needed) return <>{children}</>;
  if (methods === null) return null;
  const canSkip = methods.includes("email");
  if (skipped && canSkip) return <>{children}</>;

  return (
    <div className="flex min-h-dvh flex-col bg-background" data-testid="add-number-gate">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-8">
        <div className="mb-2 flex justify-center">
          <UpMark className="h-10 w-10" />
        </div>
        <p className="mx-auto max-w-[20rem] text-balance text-center text-sm text-muted-foreground">
          {canSkip
            ? t("addNumber.upNowSignsYouInWith")
            : t("addNumber.upSignsYouInWithYour")}
        </p>
        <AddNumberFlow
          onAdded={onAdded}
          onCancel={
            canSkip
              ? () => {
                  window.sessionStorage.setItem(SKIP_KEY, userId);
                  setSkipped(true);
                }
              : null
          }
        />
      </div>
    </div>
  );
}
