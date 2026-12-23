import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
import Link from "next/link";
import { KeyRound, Lock, ServerCog, Smartphone } from "lucide-react";
import { UpMark } from "@/components/up/up-mark";
import { LegalFooter } from "./legal-page";

const POINTS = [
  {
    icon: Lock,
    get title() { return t("landing.lockedOnYourDevice"); },
    get body() { return t("landing.messagesPhotosFilesVoiceNotesAnd"); },
  },
  {
    icon: KeyRound,
    get title() { return t("landing.onlyThePeopleInTheChat"); },
    get body() { return t("landing.eachDeviceMakesItsOwnKeys"); },
  },
  {
    icon: ServerCog,
    get title() { return t("landing.theServerKeepsLittleAndNot"); },
    get body() { return t("landing.waitingMessagesAreDeletedOnceYour"); },
  },
  {
    icon: Smartphone,
    get title() { return t("landing.onEveryDeviceYouUse"); },
    get body() { return t("landing.worksInAnyModernBrowserAnd"); },
  },
] as const;

/** The public landing page (up-launch LN-3): what Up is and how its encryption works. */
export function Landing() {
  return (
    <div className="min-h-dvh bg-background" data-testid="landing-page">
      <header className="bg-up-accent text-white dark:bg-up-accent-soft">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2.5 px-5">
          <UpMark className="h-8 w-8 bg-white text-up-accent dark:bg-up-accent dark:text-up-accent-foreground" title="" />
          <span className="text-[15px] font-semibold tracking-wide">{t("landing.up")}</span>
          <Link
            href="/login"
            className="ms-auto rounded-full bg-white/15 px-4 py-1.5 text-sm font-medium hover:bg-white/25"
            data-testid="landing-sign-in"
          >
            {t("landing.signIn")}
          </Link>
        </div>
        <div className="mx-auto max-w-5xl px-5 pb-16 pt-10">
          <h1 className="max-w-2xl text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
            {t("landing.privateMessagingForYourTeamEncrypted")}
          </h1>
          <p className="mt-4 max-w-xl text-base text-white/85">
            {t("landing.chatOneToOneOrIn")}
          </p>
          <Link
            href="/login"
            className="mt-8 inline-flex h-11 items-center rounded-full bg-white px-6 text-sm font-semibold text-up-accent shadow-sm hover:bg-white/90"
            data-testid="landing-get-started"
          >
            {t("landing.getStarted")}
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 py-14">
        <h2 className="text-xl font-semibold tracking-tight">{t("landing.howTheEncryptionWorks")}</h2>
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
          {rich("landing.readMore", {
            privacy: (words) => <Link href="/privacy" className="font-medium text-up-accent hover:underline">{words}</Link>,
            terms: (words) => <Link href="/terms" className="font-medium text-up-accent hover:underline">{words}</Link>,
          })}
        </p>
      </main>
      <LegalFooter />
    </div>
  );
}
