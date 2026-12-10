"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { OAuthProviderInfo } from "@saas/contracts/auth";
import { AuthFrame, HowToPanel } from "@/components/auth/auth-frame";
import { CodeStep, EmailStep, NameStep, WelcomeStep } from "@/components/auth/steps";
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

type Step = "welcome" | "email" | "code" | "name";

const OFFLINE = "Couldn't reach Up. Check your connection and try again.";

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
 * Sign in to Up, the way a messenger opens: a welcome screen, then the email,
 * then the six-digit code, then (for an account with no name yet) a name.
 * Email codes, and OAuth when the server has a provider configured, are the
 * only ways in from this page. Developers who need a session token use the
 * CLI or the API directly; there is no field for pasting one here.
 */
export default function LoginPage() {
  const router = useRouter();
  const { client, target, availableTargets, setTarget, setToken, isLocked, deployEnv } = useSession();

  const [step, setStep] = React.useState<Step>("welcome");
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

  /** Ask for a code; resolves to an error message, or null when one was sent. */
  const requestCode = async (): Promise<string | null> => {
    const r = await wrap(() => client.auth.loginStart({ email: email.trim() }));
    if (!r.ok) {
      if (r.error.code === "network_error") return OFFLINE;
      if (r.status === 429) return "Too many codes asked for. Wait a minute and try again.";
      return r.error.message;
    }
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
    const failed = await requestCode();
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
    setCodeNotice(`We sent a new code to ${email.trim()}.`);
    setFocusTick((n) => n + 1);
  };

  const finish = async (token: string) => {
    router.push(await afterSignIn(createClient(target, token)));
  };

  const verify = async (code: string) => {
    if (!challengeId || verifying) return;
    setVerifying(true);
    setCodeError(null);
    const r = await wrap(() => client.auth.loginComplete({ challengeId, code }));
    if (!r.ok) {
      setVerifying(false);
      setCodeError(r.error.code === "network_error" ? OFFLINE : "That code isn't right. Check the email we sent and try again.");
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
    if (problem || saving || !sessionToken) return;
    setSaving(true);
    const signedIn = createClient(target, sessionToken);
    const r = await wrap(() => signedIn.auth.updateProfile({ displayName: name.trim() }));
    if (!r.ok) {
      setSaving(false);
      setNameError(r.error.code === "network_error" ? OFFLINE : r.error.message);
      return;
    }
    if (photo) {
      const uploaded = await wrap(() => signedIn.auth.setProfilePhoto(photo.blob, photo.type));
      if (!uploaded.ok) {
        setSaving(false);
        setNameError(`Your name is saved, but the photo wasn't: ${uploaded.error.message}`);
        setPhoto(null);
        return;
      }
    }
    await finish(sessionToken);
  };

  const backToEmail = () => {
    setCodeError(null);
    setCodeNotice(null);
    setDigits(emptyCode());
    setStep("email");
  };

  const howToStep = step === "code" ? 2 : step === "name" ? 3 : 1;

  return (
    <AuthFrame aside={<HowToPanel current={howToStep} />} brand={brandName()} testId="login-page">
      {step === "welcome" && (
        <WelcomeStep onStart={() => setStep("email")}>
          {!isLocked && availableTargets.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Server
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
      {step === "email" && (
        <EmailStep
          email={email}
          onEmailChange={(value) => {
            setEmail(value);
            if (emailError) setEmailError(null);
          }}
          onSubmit={() => void submitEmail()}
          onBack={() => setStep("welcome")}
          busy={sending}
          error={emailError}
          providers={providers}
          onProvider={startOAuth}
        />
      )}
      {step === "code" && (
        <CodeStep
          email={email.trim()}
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
