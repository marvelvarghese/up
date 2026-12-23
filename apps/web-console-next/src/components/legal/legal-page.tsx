import { t } from "@/lib/i18n";
import Link from "next/link";
import { UpMark } from "@/components/up/up-mark";
import { LEGAL } from "@/lib/legal";

/** The frame of the public documents (LN-3): no sign-in, no app chrome, readable on a phone. */
export function LegalPage({ title, testId, children }: { title: string; testId: string; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background" data-testid={testId}>
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-2.5 px-5">
          <Link href="/" className="flex items-center gap-2.5" aria-label="Up home">
            <UpMark className="h-7 w-7 bg-up-accent text-up-accent-foreground" title="" />
            <span className="text-[15px] font-semibold tracking-wide">Up</span>
          </Link>
          <nav className="ml-auto flex gap-4 text-sm text-muted-foreground">
            <Link href="/privacy" className="hover:text-foreground">Privacy</Link>
            <Link href="/terms" className="hover:text-foreground">Terms</Link>
            <Link href="/login" className="font-medium text-up-accent hover:underline">Sign in</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 pb-20 pt-10">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {LEGAL.company} · Effective {formatDate(LEGAL.effective)}
        </p>
        <div className="legal mt-8 space-y-8 text-[15px] leading-relaxed [&_h2]:mb-3 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_p+p]:mt-3 [&_ul]:space-y-1.5">
          {children}
        </div>
      </main>
      <LegalFooter />
    </div>
  );
}

export function LegalFooter() {
  return (
    <footer className="border-t py-6 text-center text-xs text-muted-foreground">
      © {new Date(LEGAL.effective).getUTCFullYear()} {LEGAL.company} ·{" "}
      <Link href="/privacy" className="hover:text-foreground">{t("legalPage.privacy")}</Link> ·{" "}
      <Link href="/terms" className="hover:text-foreground">{t("legalPage.terms")}</Link>
    </footer>
  );
}

/** How to reach the company, or a plain note that the address is still to come. */
export function Contact() {
  return LEGAL.contactEmail ? (
    <a href={`mailto:${LEGAL.contactEmail}`} className="font-medium text-up-accent hover:underline" data-testid="legal-contact">
      {LEGAL.contactEmail}
    </a>
  ) : (
    <span data-testid="legal-contact-pending">the contact address we will publish on this page before launch</span>
  );
}

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
