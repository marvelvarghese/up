"use client";

import { useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import type { OAuthProviderInfo, SignInMethod } from "@saas/contracts/auth";
import { AuthFrame, HowToPanel } from "@/components/auth/auth-frame";
import { CodeStep, EmailStep, NameStep, PhoneStep, WelcomeStep } from "@/components/auth/steps";
import { useSession } from "@/lib/session";
import { resolvePostAuthDestination } from "@/lib/last-org";
import { wrap, createClient } from "@/lib/api";
import { brandName } from "@/lib/app-config";
import { readPendingJoin } from "@/lib/up/pending-join";
import type { Encoded } from "@/lib/up/image";
import { PhotoCropDialog, usePicturePicker } from "@/components/up/photo-crop";
import {
  RESEND_AFTER_SECONDS,
  emailProblem,
  emptyCode,
  nameProblem,
  secondsLeft,
  visibleDebugCode,
} from "@/lib/auth/sign-in";
import { countries as allCountries, guessCountry, parsePhone, phoneErrorMessage } from "@/lib/auth/phone";

type Step = "welcome" | "phone" | "email" | "code" | "name";

/** Used when the server can't say which methods it offers (older servers): all of them. */
const ALL_METHODS: SignInMethod[] = ["phone", "email", "oauth"];

const offline = () => t("common.couldntReachUpCheckYourConnection");

/** Where a fresh sign-in goes: back to a waiting invitation link, else home. */
async function afterSignIn(client: Parameters<typeof resolvePostAuthDestination>[0]): Promise<string> {
  return readPendingJoin() ? "/join" : resolvePostAuthDestination(client);
}

/** Ticks once a second while `active`, so a countdown can re-render. */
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
 * Sign in to Up, the way a messenger opens: a welcome screen, then your
 * mobile number (up-phone), then the six-digit code we text, then (for a new
 * account) a name. While the server still offers it, "Sign in with email
 * instead" opens the email form, with OAuth when a provider is configured. Developers who need a session token use the
 * CLI or the API directly; there is no field for pasting one here.
 */
export default function LoginPage() {
  const language = useLanguage();
  const router = useRouter();
  const { client, target, availableTargets, setTarget, setToken, isLocked, deployEnv } = useSession();

  const [step, setStep] = React.useState<Step>("welcome");
  const [methods, setMethods] = React.useState<SignInMethod[]>(ALL_METHODS);
  // The names are in the app's language, so the list is made again when it changes.
  const countryList = React.useMemo(() => allCountries(), [language]);
  const [country, setCountry] = React.useState("US");
  React.useEffect(() => setCountry(guessCountry(navigator.languages ?? [navigator.language])), []);
  const [number, setNumber] = React.useState("");
  const [phoneError, setPhoneError] = React.useState<string | null>(null);
  /** How the current code went out; decides which routes check it. */
  const [via, setVia] = React.useState<"phone" | "email">("phone");
  const [phoneDisplay, setPhoneDisplay] = React.useState("");
  /** A new number's code, kept for the name step, which sends it again with the name. */
  const [pendingCode, setPendingCode] = React.useState<string | null>(null);
  const [email, setEmail] = React.useState("");
  const [emailError, setEmailError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);

  const [challengeId, setChallengeId] = React.useState<string | null>(null);
  const [sentAt, setSentAt] = React.useState(0);
  const [digits, setDigits] = React.useState<string[]>(emptyCode);
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const [codeNotice, setCodeNotice] = React.useState<string | null>(null);
  const [verifying, setVerifying] = React.useState(false);
  const [resending, setResending] = React.useState(false);
  const [debugCode, setDebugCode] = React.useState<string | null>(null);
  const [debugDismissed, setDebugDismissed] = React.useState(false);

  const [sessionToken, setSessionToken] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [nameError, setNameError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  // The first-run photo (UP7): cropped here, uploaded with the name.
  const [cropping, setCropping] = React.useState<File | null>(null);
  const [photo, setPhoto] = React.useState<Encoded | null>(null);
  const [photoUrl, setPhotoUrl] = React.useState<string | null>(null);
  const picker = usePicturePicker(setCropping);
  React.useEffect(() => {
    if (!photo) return setPhotoUrl(null);
    const url = URL.createObjectURL(photo.blob);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const [providers, setProviders] = React.useState<OAuthProviderInfo[]>([]);

  // Only providers the server has configured get a button; today that's none.
  React.useEffect(() => {
    let cancelled = false;
    void wrap(() => client.auth.listOAuthProviders()).then((r) => {
      if (!cancelled && r.ok) setProviders(r.data.providers);
    });
    void wrap(() => client.auth.signInMethods()).then((r) => {
      if (!cancelled && r.ok && r.data.methods.length > 0) setMethods(r.data.methods);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const now = useNow(step === "code");
  const resendIn = step === "code" ? secondsLeft(sentAt, now, RESEND_AFTER_SECONDS) : 0;

  // The first box takes focus when the code step opens, and again after a
  // rejected code or a resend clears the boxes (once they're enabled again).
  const [focusTick, setFocusTick] = React.useState(0);
  React.useEffect(() => {
    if (step === "code") document.querySelector<HTMLInputElement>('[data-testid="code-digit-1"]')?.focus();
  }, [step, focusTick]);

  const startOAuth = React.useCallback(
    (providerId: string) => {
      const returnTo = `${window.location.origin}/auth/callback`;
      window.location.href = client.auth.oauthStartUrl(providerId, returnTo);
    },
    [client],
  );

  /** Text a code to the number; resolves to an error message, or null when one was sent. */
  const requestPhoneCode = async (): Promise<string | null> => {
    const parsed = parsePhone(country, number);
    if ("problem" in parsed) return parsed.problem;
    const r = await wrap(() => client.auth.phoneStart({ phone: parsed.e164 }));
    if (!r.ok) {
      if (r.error.code === "network_error") return offline();
      const retry = r.error.details?.["retryAfterSeconds"];
      return phoneErrorMessage(r.error.code, typeof retry === "number" ? retry : undefined);
    }
    setVia("phone");
    setPhoneDisplay(parsed.display);
    setChallengeId(r.data.challengeId);
    setDebugCode(visibleDebugCode(r.data.delivery.code, deployEnv ?? target.name));
    setDebugDismissed(false);
    setSentAt(Date.now());
    setDigits(emptyCode());
    return null;
  };

  const submitPhone = async () => {
    if (sending) return;
    const parsed = parsePhone(country, number);
    if ("problem" in parsed) {
      setPhoneError(parsed.problem);
      return;
    }
    setSending(true);
    const failed = await requestPhoneCode();
    setSending(false);
    if (failed) {
      setPhoneError(failed);
      return;
    }
    setCodeError(null);
    setCodeNotice(null);
    setStep("code");
  };

  /** Ask for a code; resolves to an error message, or null when one was sent. */
  const requestCode = async (): Promise<string | null> => {
    if (via === "phone") return requestPhoneCode();
    const r = await wrap(() => client.auth.loginStart({ email: email.trim() }));
    if (!r.ok) {
      if (r.error.code === "network_error") return offline();
      if (r.status === 429) return t("login.tooManyCodesAskedForWait");
      return r.error.message;
    }
    setVia("email");
    setChallengeId(r.data.challengeId);
    setDebugCode(visibleDebugCode(r.data.delivery.code, deployEnv ?? target.name));
    setDebugDismissed(false);
    setSentAt(Date.now());
    setDigits(emptyCode());
    return null;
  };

  const submitEmail = async () => {
    const problem = emailProblem(email);
    setEmailError(problem);
    if (problem || sending) return;
    setSending(true);
    setVia("email");
    const r0 = await wrap(() => client.auth.loginStart({ email: email.trim() }));
    let failed: string | null = null;
    if (!r0.ok) {
      failed = r0.error.code === "network_error" ? offline() : r0.status === 429 ? t("login.tooManyCodesAskedForWait") : r0.error.message;
    } else {
      setChallengeId(r0.data.challengeId);
      setDebugCode(visibleDebugCode(r0.data.delivery.code, deployEnv ?? target.name));
      setDebugDismissed(false);
      setSentAt(Date.now());
      setDigits(emptyCode());
    }
    setSending(false);
    if (failed) {
      setEmailError(failed);
      return;
    }
    setCodeError(null);
    setCodeNotice(null);
    setStep("code");
  };

  const resend = async () => {
    if (resending) return;
    setResending(true);
    setCodeError(null);
    setCodeNotice(null);
    const failed = await requestCode();
    setResending(false);
    if (failed) {
      setCodeError(failed);
      return;
    }
    setCodeNotice(t("login.weSentANewCodeTo", { to: via === "phone" ? phoneDisplay : email.trim() }));
    setFocusTick((n) => n + 1);
  };

  const finish = async (token: string) => {
    router.push(await afterSignIn(createClient(target, token)));
  };

  const verifyPhone = async (code: string) => {
    if (!challengeId) return;
    const r = await wrap(() => client.auth.phoneVerify({ challengeId, code }));
    if (!r.ok) {
      setVerifying(false);
      if (r.error.code === "display_name_required") {
        // A new number: the code is right and still valid. Ask for a name,
        // then send the code again with it (saveName).
        setPendingCode(code);
        setStep("name");
        return;
      }
      setCodeError(r.error.code === "network_error" ? offline() : phoneErrorMessage(r.error.code));
      setDigits(emptyCode());
      setFocusTick((n) => n + 1);
      return;
    }
    setToken(r.data.token);
    await finish(r.data.token);
  };

  const verify = async (code: string) => {
    if (!challengeId || verifying) return;
    setVerifying(true);
    setCodeError(null);
    if (via === "phone") return verifyPhone(code);
    const r = await wrap(() => client.auth.loginComplete({ challengeId, code }));
    if (!r.ok) {
      setVerifying(false);
      setCodeError(r.error.code === "network_error" ? offline() : t("login.thatCodeIsntRightCheckThe"));
      setDigits(emptyCode());
      setFocusTick((n) => n + 1);
      return;
    }
    setToken(r.data.token);
    if (!r.data.user.displayName?.trim()) {
      setSessionToken(r.data.token);
      setVerifying(false);
      setStep("name");
      return;
    }
    await finish(r.data.token);
  };

  const saveName = async () => {
    const problem = nameProblem(name);
    setNameError(problem);
    if (problem || saving) return;
    let token = sessionToken;
    setSaving(true);
    if (via === "phone" && pendingCode && challengeId) {
      // The new account is made now, with its name.
      const made = await wrap(() => client.auth.phoneVerify({ challengeId, code: pendingCode, displayName: name.trim() }));
      if (!made.ok) {
        setSaving(false);
        setNameError(made.error.code === "network_error" ? offline() : phoneErrorMessage(made.error.code));
        return;
      }
      token = made.data.token;
      setToken(token);
      setSessionToken(token);
      setPendingCode(null);
    } else {
      if (!token) {
        setSaving(false);
        return;
      }
      const signedInFirst = createClient(target, token);
      const r = await wrap(() => signedInFirst.auth.updateProfile({ displayName: name.trim() }));
      if (!r.ok) {
        setSaving(false);
        setNameError(r.error.code === "network_error" ? offline() : r.error.message);
        return;
      }
    }
    const signedIn = createClient(target, token!);
    if (photo) {
      const uploaded = await wrap(() => signedIn.auth.setProfilePhoto(photo.blob, photo.type));
      if (!uploaded.ok) {
        setSaving(false);
        setNameError(t("login.yourNameIsSavedButThe", { message: uploaded.error.message }));
        setPhoto(null);
        return;
      }
    }
    await finish(token!);
  };

  const backToEmail = () => {
    setCodeError(null);
    setCodeNotice(null);
    setDigits(emptyCode());
    setStep(via === "phone" ? "phone" : "email");
  };

  const canUseEmail = methods.includes("email");

  const howToStep = step === "code" ? 2 : step === "name" ? 3 : 1;

  return (
    <AuthFrame aside={<HowToPanel current={howToStep} />} brand={brandName()} testId="login-page">
      {step === "welcome" && (
        <WelcomeStep onStart={() => setStep("phone")}>
          {!isLocked && availableTargets.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {t("login.server")}
              <select
                value={target.name}
                onChange={(e) => {
                  const next = availableTargets.find((t) => t.name === e.currentTarget.value);
                  if (next) setTarget(next);
                }}
                className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                data-testid="api-target"
              >
                {availableTargets.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </WelcomeStep>
      )}
      {step === "phone" && (
        <PhoneStep
          countries={countryList}
          country={country}
          onCountryChange={(iso) => {
            setCountry(iso);
            if (phoneError) setPhoneError(null);
          }}
          number={number}
          onNumberChange={(value) => {
            setNumber(value);
            if (phoneError) setPhoneError(null);
          }}
          onSubmit={() => void submitPhone()}
          onBack={() => setStep("welcome")}
          busy={sending}
          error={phoneError}
          onUseEmail={canUseEmail ? () => setStep("email") : null}
        />
      )}
      {step === "email" && (
        <EmailStep
          email={email}
          onEmailChange={(value) => {
            setEmail(value);
            if (emailError) setEmailError(null);
          }}
          onSubmit={() => void submitEmail()}
          onBack={() => setStep("phone")}
          busy={sending}
          error={emailError}
          providers={methods.includes("oauth") ? providers : []}
          onProvider={startOAuth}
        />
      )}
      {step === "code" && (
        <CodeStep
          email={via === "phone" ? phoneDisplay : email.trim()}
          kind={via}
          digits={digits}
          onDigits={(next) => {
            setDigits(next);
            if (codeError) setCodeError(null);
          }}
          onComplete={(code) => void verify(code)}
          onWrongEmail={backToEmail}
          onResend={() => void resend()}
          resendIn={resendIn}
          resending={resending}
          verifying={verifying}
          error={codeError}
          notice={codeNotice}
          debugCode={debugDismissed ? null : debugCode}
          onDismissDebug={() => setDebugDismissed(true)}
        />
      )}
      {step === "name" && (
        <NameStep
          name={name}
          onNameChange={(value) => {
            setName(value);
            if (nameError) setNameError(null);
          }}
          onSubmit={() => void saveName()}
          busy={saving}
          error={nameError}
          photoUrl={photoUrl}
          onPickPhoto={picker.pick}
        />
      )}
      {step === "name" && picker.input}
      <PhotoCropDialog
        file={cropping}
        onCancel={() => setCropping(null)}
        onDone={(encoded) => {
          setPhoto(encoded);
          setCropping(null);
        }}
      />
    </AuthFrame>
  );
}
