import Link from "next/link";
import { KeyRound, Lock, ServerCog, Smartphone } from "lucide-react";
import { UpMark } from "@/components/up/up-mark";
import { LegalFooter } from "./legal-page";

const POINTS = [
  {
    icon: Lock,
    title: "Locked on your device",
    body: "Messages, photos, files, voice notes and Status are encrypted in your browser before they leave it, with the Signal protocol.",
  },
  {
    icon: KeyRound,
    title: "Only the people in the chat hold the keys",
    body: "Each device makes its own keys. Our server passes on locked data it cannot open, and keeps no key that could.",
  },
  {
    icon: ServerCog,
    title: "The server keeps little, and not for long",
    body: "Waiting messages are deleted once your device collects them. Everything we do keep, and for how long, is listed in our privacy policy.",
  },
  {
    icon: Smartphone,
    title: "On every device you use",
    body: "Works in any modern browser and installs like an app. Link a second device with a QR code; compare safety numbers to check who you are talking to.",
  },
] as const;

/** The public landing page (up-launch LN-3): what Up is and how its encryption works. */
export function Landing() {
  return (
    <div className="min-h-dvh bg-background" data-testid="landing-page">
      <header className="bg-up-accent text-white dark:bg-up-accent-soft">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2.5 px-5">
          <UpMark className="h-8 w-8 bg-white text-up-accent dark:bg-up-accent dark:text-up-accent-foreground" title="" />
          <span className="text-[15px] font-semibold tracking-wide">Up</span>
          <Link
            href="/login"
            className="ml-auto rounded-full bg-white/15 px-4 py-1.5 text-sm font-medium hover:bg-white/25"
            data-testid="landing-sign-in"
          >
            Sign in
          </Link>
        </div>
        <div className="mx-auto max-w-5xl px-5 pb-16 pt-10">
          <h1 className="max-w-2xl text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
            Private messaging for your team, encrypted from end to end.
          </h1>
          <p className="mt-4 max-w-xl text-base text-white/85">
            Chat one to one or in groups, share photos, files and voice notes, and post a Status. Only the people
            you message can read any of it. Not us, and not anyone between you.
          </p>
          <Link
            href="/login"
            className="mt-8 inline-flex h-11 items-center rounded-full bg-white px-6 text-sm font-semibold text-up-accent shadow-sm hover:bg-white/90"
            data-testid="landing-get-started"
          >
            Get started
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 py-14">
        <h2 className="text-xl font-semibold tracking-tight">How the encryption works</h2>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          {POINTS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-xl border bg-card p-5">
              <Icon className="h-6 w-6 text-up-accent" aria-hidden />
              <h3 className="mt-3 font-medium">{title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
            </div>
          ))}
        </div>
        <p className="mt-10 text-sm text-muted-foreground">
          Read exactly what our server keeps in the{" "}
          <Link href="/privacy" className="font-medium text-up-accent hover:underline">privacy policy</Link>, and the{" "}
          <Link href="/terms" className="font-medium text-up-accent hover:underline">terms of service</Link>.
        </p>
      </main>
      <LegalFooter />
    </div>
  );
}
