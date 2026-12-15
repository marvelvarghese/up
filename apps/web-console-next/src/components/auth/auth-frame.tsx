import * as React from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import { UpMark } from "@/components/up/up-mark";
import { cn } from "@/lib/cn";

/**
 * The frame every sign-in and onboarding screen sits in.
 *
 * On a phone (up to 640 px) the screen is the page: full height, nothing
 * around it, the way a messenger opens. From 641 px it becomes WhatsApp Web's
 * linking layout in Up's colours: an indigo band across the top with the mark,
 * a card centred on a calm surface, an optional panel of steps beside the
 * card's content (from 1024 px), and the encryption line underneath.
 */
export function AuthFrame({
  aside,
  children,
  brand = "Up",
  testId,
}: {
  /** Shown to the left of the content on wide screens only. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  brand?: string;
  testId?: string;
}) {
  return (
    <div className="relative min-h-dvh bg-background wide:bg-up-thread" data-testid={testId}>
      <div aria-hidden className="absolute inset-x-0 top-0 hidden h-56 bg-up-accent dark:bg-up-accent-soft wide:block" />
      <header className="relative mx-auto hidden h-20 max-w-[1000px] items-center gap-2.5 px-6 text-white wide:flex">
        <UpMark className="h-8 w-8 bg-white text-up-accent dark:bg-up-accent dark:text-up-accent-foreground" title="" />
        <span className="text-[15px] font-semibold tracking-wide">{brand}</span>
      </header>
      <main className="relative flex min-h-dvh flex-col wide:mx-auto wide:block wide:min-h-0 wide:max-w-[1000px] wide:px-6 wide:pb-10">
        <div
          className={cn(
            "flex flex-1 flex-col wide:min-h-[520px] wide:rounded-xl wide:border wide:bg-card wide:shadow-[0_6px_28px_-12px_rgba(15,23,42,0.25)]",
            aside && "lg:grid lg:grid-cols-[minmax(0,1fr)_420px]",
          )}
        >
          {aside && (
            <aside className="hidden border-r px-12 py-14 lg:block" aria-label="How to use Up on this computer">
              {aside}
            </aside>
          )}
          <div className="flex flex-1 flex-col wide:px-10 wide:py-10">{children}</div>
        </div>
        <p className="mt-6 hidden items-center justify-center gap-1.5 text-xs text-muted-foreground wide:flex">
          <Lock className="h-3.5 w-3.5" aria-hidden />
          Your messages are end-to-end encrypted. Only the people you message can read them.
        </p>
        <p className="pb-4 pt-2 text-center text-xs text-muted-foreground wide:pb-0 wide:pt-3">
          <Link href="/privacy" className="hover:text-foreground">Privacy</Link> ·{" "}
          <Link href="/terms" className="hover:text-foreground">Terms</Link>
        </p>
      </main>
    </div>
  );
}

/** "How to use Up on this computer": the three steps beside the sign-in card. */
export function HowToPanel({ current }: { current: 1 | 2 | 3 }) {
  const steps = [
    { title: "Enter your email", body: "The address your invitation was sent to." },
    { title: "Type the 6-digit code we email you", body: "There's no password to remember." },
    { title: "This computer makes your keys", body: "Messages are encrypted here, before they leave." },
  ];
  return (
    <div data-testid="how-to-panel">
      <h2 className="text-[22px] font-light leading-snug tracking-tight text-foreground/90">
        How to use Up on this computer
      </h2>
      <ol className="mt-8 space-y-6">
        {steps.map((step, i) => {
          const n = (i + 1) as 1 | 2 | 3;
          const active = n === current;
          return (
            <li key={step.title} className="flex gap-4" aria-current={active ? "step" : undefined}>
              <span
                className={cn(
                  "grid h-7 w-7 shrink-0 place-items-center rounded-full border text-sm font-medium tabular-nums transition-colors",
                  active ? "border-up-accent bg-up-accent text-up-accent-foreground" : n < current ? "border-up-accent text-up-accent" : "text-muted-foreground",
                )}
              >
                {n}
              </span>
              <span className="pt-0.5">
                <span className={cn("block text-[15px]", active ? "font-medium text-foreground" : "text-foreground/80")}>
                  {step.title}
                </span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{step.body}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-10 text-sm text-muted-foreground">
        Use the same email on your phone and here: each browser you sign in with becomes one of your devices.
      </p>
    </div>
  );
}

/**
 * One screen of the flow: a back arrow, a centred title, the content, and the
 * primary action pinned to the bottom on a phone.
 */
export function StepScreen({
  title,
  titleId,
  onBack,
  backLabel = "Back",
  children,
  footer,
  testId,
}: {
  title: React.ReactNode;
  titleId: string;
  onBack?: () => void;
  backLabel?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      aria-labelledby={titleId}
      data-testid={testId}
      className="flex flex-1 flex-col px-6 pb-[max(env(safe-area-inset-bottom),1.5rem)] pt-[max(env(safe-area-inset-top),0.5rem)] wide:p-0"
    >
      <div className="flex h-12 items-center wide:h-8">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            className="-ml-2 grid h-10 w-10 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>
        )}
      </div>
      <h1
        id={titleId}
        tabIndex={-1}
        className="mt-2 text-center text-xl font-semibold tracking-tight text-foreground outline-none wide:mt-0"
      >
        {title}
      </h1>
      <div className="mt-3 flex flex-1 flex-col">{children}</div>
      {footer && <div className="flex flex-col items-center gap-3 pt-8">{footer}</div>}
    </section>
  );
}
