"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
import * as React from "react";
import { Camera, Loader2, User, X } from "lucide-react";
import type { OAuthProviderInfo } from "@saas/contracts/auth";
import { cn } from "@/lib/cn";
import { formatCountdown, type CodeDigits } from "@/lib/auth/sign-in";
import { StepScreen } from "./auth-frame";
import { CodeInput } from "./code-input";
import { WelcomeArt } from "./welcome-art";

/** The flow's one kind of primary button: a full pill in the accent. */
export const PillButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }
>(({ className, loading, disabled, children, ...props }, ref) => (
  <button
    ref={ref}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    className={cn(
      "inline-flex h-12 w-full max-w-xs items-center justify-center gap-2 rounded-full bg-up-accent px-8 text-[16px] font-semibold text-up-accent-foreground shadow-sm transition-colors",
      "[@media(hover:hover)]:hover:bg-up-accent/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      "disabled:cursor-not-allowed disabled:opacity-60 wide:w-auto wide:min-w-[160px]",
      className,
    )}
    {...props}
  >
    {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
    {children}
  </button>
));
PillButton.displayName = "PillButton";

/** An inline error, announced when it appears. Empty keeps its line so the layout doesn't jump. */
function FieldError({ id, message, testId }: { id: string; message: string | null; testId?: string }) {
  return (
    <p id={id} role="alert" aria-live="assertive" data-testid={message ? testId : undefined} className="min-h-5 text-center text-sm text-destructive">
      {message ?? ""}
    </p>
  );
}

const linkButton =
  "rounded font-medium text-up-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent";

// ── 1. Welcome ─────────────────────────────────────────────────────────────

export function WelcomeStep({ onStart, children }: { onStart: () => void; children?: React.ReactNode }) {
  return (
    <section
      aria-labelledby="welcome-title"
      data-testid="welcome-step"
      className="flex flex-1 flex-col items-center px-8 pb-[max(env(safe-area-inset-bottom),1.75rem)] pt-[max(env(safe-area-inset-top),1rem)] text-center wide:p-0"
    >
      <div className="flex flex-1 flex-col items-center justify-center">
        <WelcomeArt className="h-52 w-52 wide:h-44 wide:w-44" />
        <h1 id="welcome-title" tabIndex={-1} className="mt-10 text-[30px] font-bold leading-9 tracking-[-0.02em] outline-none wide:mt-8 wide:text-[26px]">
          {t("signIn.welcomeToUp")}
        </h1>
        <p className="mt-3 max-w-[18rem] text-balance text-[16px] leading-relaxed text-muted-foreground">
          {t("signIn.privateMessagesForThePeopleYou")}
        </p>
      </div>
      <div className="flex w-full flex-col items-center gap-4 pt-10">
        <p className="max-w-[19rem] text-xs leading-relaxed text-muted-foreground">
          {t("signIn.youllSignInWithYourMobile")}
        </p>
        <PillButton type="button" onClick={onStart} data-testid="welcome-start">
          {t("signIn.getStarted")}
        </PillButton>
        {children}
      </div>
    </section>
  );
}

// ── 2. Email ───────────────────────────────────────────────────────────────

const PROVIDER_ICONS: Record<string, React.ReactNode> = {
  github: (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  ),
  google: (
    <svg viewBox="0 0 18 18" aria-hidden="true" className="h-4 w-4">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.02-3.7H.96v2.34A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.98 10.72a5.4 5.4 0 0 1 0-3.44V4.94H.96a9 9 0 0 0 0 8.12l3.02-2.34z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 9 0 9 9 0 0 0 .96 4.94l3.02 2.34C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  ),
};

/** "Continue with …", only for providers the server says are configured. */
export function OAuthButtons({ providers, onPick }: { providers: OAuthProviderInfo[]; onPick: (id: string) => void }) {
  if (providers.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="oauth-providers">
      {providers.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onPick(p.id)}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-full border bg-background text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
        >
          {PROVIDER_ICONS[p.id] ?? null}
          {t("signIn.continueWith", { name: p.displayName })}
        </button>
      ))}
      <div className="flex items-center gap-3 py-2 text-[11px] uppercase tracking-wide text-muted-foreground" aria-hidden>
        <span className="h-px flex-1 bg-border" />
        {t("signIn.or")}
        <span className="h-px flex-1 bg-border" />
      </div>
    </div>
  );
}

export function EmailStep({
  email,
  onEmailChange,
  onSubmit,
  onBack,
  busy,
  error,
  providers,
  onProvider,
}: {
  email: string;
  onEmailChange: (value: string) => void;
  onSubmit: () => void;
  onBack: () => void;
  busy: boolean;
  error: string | null;
  providers: OAuthProviderInfo[];
  onProvider: (id: string) => void;
}) {
  return (
    <form
      noValidate
      className="flex flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <StepScreen
        title={t("signIn.enterYourEmail")}
        titleId="email-title"
        onBack={onBack}
        testId="email-step"
        footer={
          <PillButton type="submit" loading={busy} data-testid="email-next">
            {t("common.next")}
          </PillButton>
        }
      >
        <p className="mx-auto max-w-[19rem] text-balance text-center text-sm leading-relaxed text-muted-foreground" id="email-help">
          {t("signIn.wellSendYouA6Digit")}
        </p>
        <div className="mx-auto mt-8 w-full max-w-[19rem]">
          <OAuthButtons providers={providers} onPick={onProvider} />
          <label htmlFor="email" className="block text-xs font-medium text-up-accent">
            {t("signIn.emailAddress")}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            dir="ltr"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            required
            value={email}
            onChange={(e) => onEmailChange(e.currentTarget.value)}
            placeholder="you@example.com"
            aria-invalid={error ? true : undefined}
            aria-describedby="email-help email-error"
            data-testid="email-input"
            className={cn(
              "mt-1 h-11 w-full rounded-none border-0 border-b-2 bg-transparent px-0.5 text-base text-foreground placeholder:text-muted-foreground/70",
              "focus:outline-none focus-visible:outline-none",
              error ? "border-destructive" : "border-up-accent",
            )}
          />
          <div className="mt-3">
            <FieldError id="email-error" message={error} testId="email-error" />
          </div>
        </div>
      </StepScreen>
    </form>
  );
}

// ── 2. Your number (up-phone) ──────────────────────────────────────────────

export function PhoneStep({
  countries,
  country,
  onCountryChange,
  number,
  onNumberChange,
  onSubmit,
  onBack,
  busy,
  error,
  onUseEmail,
}: {
  countries: { iso: string; dial: string; name: string; flag: string }[];
  country: string;
  onCountryChange: (iso: string) => void;
  number: string;
  onNumberChange: (value: string) => void;
  onSubmit: () => void;
  /** Omit for no back arrow. */
  onBack?: () => void;
  busy: boolean;
  error: string | null;
  /** Shown while the server still offers email sign-in; null hides the link. */
  onUseEmail: (() => void) | null;
}) {
  const chosen = countries.find((c) => c.iso === country);
  return (
    <form
      noValidate
      className="flex flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <StepScreen
        title={t("signIn.enterYourPhoneNumber")}
        titleId="phone-title"
        {...(onBack ? { onBack } : {})}
        testId="phone-step"
        footer={
          <PillButton type="submit" loading={busy} data-testid="phone-next">
            {t("common.next")}
          </PillButton>
        }
      >
        <p className="mx-auto max-w-[19rem] text-balance text-center text-sm leading-relaxed text-muted-foreground" id="phone-help">
          {t("signIn.upWillTextYouA6")}
        </p>
        <div className="mx-auto mt-8 w-full max-w-[19rem]">
          <label htmlFor="phone-country" className="block text-xs font-medium text-up-accent">
            {t("signIn.country")}
          </label>
          <select
            id="phone-country"
            value={country}
            onChange={(e) => onCountryChange(e.currentTarget.value)}
            data-testid="phone-country"
            className="mt-1 h-11 w-full rounded-none border-0 border-b-2 border-up-accent bg-transparent px-0.5 text-base text-foreground focus:outline-none"
          >
            {countries.map((c) => (
              <option key={c.iso} value={c.iso}>
                {`${c.flag} ${c.name} (+${c.dial})`}
              </option>
            ))}
          </select>
          <label htmlFor="phone" className="mt-5 block text-xs font-medium text-up-accent">
            {t("signIn.phoneNumber")}
          </label>
          <div className="mt-1 flex items-end gap-3">
            <span className="h-11 shrink-0 border-b-2 border-up-accent px-1 pt-2.5 text-base tabular-nums text-foreground" data-testid="phone-dial">
              +{chosen?.dial ?? ""}
            </span>
            <input
              id="phone"
              name="phone"
              type="tel"
              dir="ltr"
              inputMode="tel"
              autoComplete="tel-national"
              autoFocus
              required
              value={number}
              onChange={(e) => onNumberChange(e.currentTarget.value)}
              placeholder={t("signIn.phoneNumber")}
              aria-invalid={error ? true : undefined}
              aria-describedby="phone-help phone-error"
              data-testid="phone-input"
              className={cn(
                "h-11 min-w-0 flex-1 rounded-none border-0 border-b-2 bg-transparent px-0.5 text-base tabular-nums text-foreground placeholder:text-muted-foreground/70",
                "focus:outline-none focus-visible:outline-none",
                error ? "border-destructive" : "border-up-accent",
              )}
            />
          </div>
          <div className="mt-3">
            <FieldError id="phone-error" message={error} testId="phone-error" />
          </div>
          {onUseEmail && (
            <p className="mt-4 text-center text-sm">
              <button type="button" onClick={onUseEmail} className={linkButton} data-testid="use-email">
                {t("signIn.signInWithEmailInstead")}
              </button>
            </p>
          )}
        </div>
      </StepScreen>
    </form>
  );
}

// ── 3. Code ────────────────────────────────────────────────────────────────

/** The test environment's code, when the API handed one back. Dismissible. */
export function DebugCodeNote({ code, onDismiss }: { code: string | null; onDismiss: () => void }) {
  if (!code) return null;
  return (
    <div
      role="note"
      data-testid="debug-code"
      className="mx-auto mt-6 flex w-full max-w-[19rem] items-center gap-2 rounded-lg border border-dashed border-amber-500/50 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
    >
      <span className="flex-1">
        {rich("signIn.testEnvironmentCode", { code: (words) => <code className="font-mono font-semibold tracking-wider">{words}</code> }, { code })}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("signIn.dismissTestCode")}
        className="grid h-6 w-6 place-items-center rounded-full hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}

export function CodeStep({
  email,
  kind = "email",
  digits,
  onDigits,
  onComplete,
  onWrongEmail,
  onResend,
  resendIn,
  resending,
  verifying,
  error,
  notice,
  debugCode,
  onDismissDebug,
}: {
  /** Where the code went: the email address, or the number as typed. */
  email: string;
  /** How it went: by email, or by text (up-phone). */
  kind?: "email" | "phone";
  digits: CodeDigits;
  onDigits: (digits: string[]) => void;
  onComplete: (code: string) => void;
  onWrongEmail: () => void;
  onResend: () => void;
  /** Seconds until resend is allowed; 0 when it is. */
  resendIn: number;
  resending: boolean;
  verifying: boolean;
  error: string | null;
  /** A polite status line, e.g. after a new code is sent. */
  notice: string | null;
  debugCode: string | null;
  onDismissDebug: () => void;
}) {
  const phone = kind === "phone";
  return (
    <StepScreen
      title={phone ? t("signIn.verifyYourNumber") : t("signIn.verifyYourEmail")}
      titleId="code-title"
      onBack={onWrongEmail}
      backLabel={phone ? t("signIn.changeNumber") : t("signIn.changeEmail")}
      testId="code-step"
    >
      <p className="mx-auto max-w-[20rem] text-balance text-center text-sm leading-relaxed text-muted-foreground">
        {phone ? t("signIn.enterThe6DigitCodeWe") : t("signIn.enterThe6DigitCodeWe2")}
        <strong className="block font-medium text-foreground [overflow-wrap:anywhere]" data-testid="code-email">
          {email}
        </strong>
        <button type="button" onClick={onWrongEmail} className={linkButton} data-testid={phone ? "wrong-number" : "wrong-email"}>
          {phone ? t("signIn.wrongNumber") : t("signIn.wrongEmail")}
        </button>
      </p>
      <form
        className="mt-8"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const code = digits.join("");
          if (code.length === digits.length) onComplete(code);
        }}
      >
        <span id="code-label" className="sr-only">
          {t("signIn.signInCode")}
        </span>
        <CodeInput
          value={digits}
          onChange={onDigits}
          onComplete={onComplete}
          disabled={verifying}
          invalid={!!error}
          labelledBy="code-label"
          describedBy="code-error"
        />
        <p className="mt-3 flex h-5 items-center justify-center gap-1.5 text-center text-sm text-muted-foreground" aria-live="polite">
          {verifying ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> {t("signIn.checking")}
            </>
          ) : (
            t("signIn.enter6DigitCode")
          )}
        </p>
        <div className="mt-2">
          <FieldError id="code-error" message={error} testId="code-error" />
        </div>
      </form>
      <div className="mt-6 border-t pt-4 text-center text-sm">
        {resendIn > 0 ? (
          <p className="text-muted-foreground" data-testid="resend-countdown">
            {rich("signIn.resendCodeIn", { time: (words) => <span className="tabular-nums">{words}</span> }, { time: formatCountdown(resendIn) })}
          </p>
        ) : (
          <button type="button" onClick={onResend} disabled={resending} className={cn(linkButton, "disabled:opacity-60")} data-testid="resend-code">
            {resending ? t("signIn.sending") : t("signIn.resendCode")}
          </button>
        )}
        <p className="mt-2 min-h-5 text-xs text-muted-foreground" role="status" data-testid="code-notice">
          {notice ?? ""}
        </p>
      </div>
      <DebugCodeNote code={debugCode} onDismiss={onDismissDebug} />
    </StepScreen>
  );
}

// ── 4. Your name ───────────────────────────────────────────────────────────

export function NameStep({
  name,
  onNameChange,
  onSubmit,
  busy,
  error,
  photoUrl = null,
  onPickPhoto,
}: {
  name: string;
  onNameChange: (value: string) => void;
  onSubmit: () => void;
  busy: boolean;
  error: string | null;
  /** The cropped photo to upload with the name (UP7), as a preview URL. */
  photoUrl?: string | null;
  onPickPhoto: () => void;
}) {
  return (
    <form
      noValidate
      className="flex flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <StepScreen
        title={t("signIn.profileInfo")}
        titleId="name-title"
        testId="name-step"
        footer={
          <PillButton type="submit" loading={busy} data-testid="name-next">
            {t("common.next")}
          </PillButton>
        }
      >
        <p className="mx-auto max-w-[19rem] text-balance text-center text-sm leading-relaxed text-muted-foreground" id="name-help">
          {t("signIn.thisIsTheNamePeopleIn")}
        </p>
        <div className="mx-auto mt-8 grid place-items-center">
          <div className="relative">
            <button
              type="button"
              onClick={onPickPhoto}
              aria-label={photoUrl ? t("signIn.changeYourProfilePhoto") : t("signIn.addAProfilePhoto")}
              className="grid h-28 w-28 place-items-center overflow-hidden rounded-full bg-muted text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
              data-testid="name-photo"
            >
              {photoUrl ? (
                <img src={photoUrl} alt="" className="h-full w-full object-cover" data-testid="name-photo-preview" />
              ) : (
                <User className="h-14 w-14" strokeWidth={1.5} aria-hidden />
              )}
            </button>
            <button
              type="button"
              aria-label={photoUrl ? t("signIn.changeYourProfilePhoto") : t("signIn.addAProfilePhoto")}
              data-testid="photo-add"
              onClick={onPickPhoto}
              className="absolute bottom-0.5 end-0.5 grid h-9 w-9 place-items-center rounded-full border-2 border-background bg-up-accent text-up-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
            >
              <Camera className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
        <div className="mx-auto mt-8 w-full max-w-[19rem]">
          <label htmlFor="display-name" className="block text-xs font-medium text-up-accent">
            {t("signIn.yourName")}
          </label>
          <input
            id="display-name"
            name="name"
            autoComplete="name"
            autoFocus
            maxLength={64}
            value={name}
            onChange={(e) => onNameChange(e.currentTarget.value)}
            placeholder={t("signIn.typeYourNameHere")}
            aria-invalid={error ? true : undefined}
            aria-describedby="name-help name-error"
            data-testid="name-input"
            className={cn(
              "mt-1 h-11 w-full rounded-none border-0 border-b-2 bg-transparent px-0.5 text-base text-foreground placeholder:text-muted-foreground/70",
              "focus:outline-none focus-visible:outline-none",
              error ? "border-destructive" : "border-up-accent",
            )}
          />
          <div className="mt-3">
            <FieldError id="name-error" message={error} testId="name-error" />
          </div>
        </div>
      </StepScreen>
    </form>
  );
}
