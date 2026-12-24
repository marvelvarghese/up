"use client";

import { useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { resolvePostAuthDestination } from "@/lib/last-org";
import { createClient } from "@/lib/api";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { readPendingJoin } from "@/lib/up/pending-join";

// Human-readable copy for the `error` codes the identity-worker callback may
// return in the URL fragment.
const ERROR_COPY: Record<string, string> = {
  get access_denied() { return t("authCallback.signInWasCancelled"); },
  get email_required() { return t("authCallback.yourProviderAccountHasNoEmail"); },
  get email_unverified() { return t("authCallback.yourProviderEmailIsntVerifiedVerify"); },
  get exchange_failed() { return t("authCallback.couldNotCompleteTheHandshakeWith"); },
  get identity_failed() { return t("authCallback.couldNotReadYourProfileFrom"); },
  get missing_code() { return t("authCallback.theProviderDidNotReturnAn"); },
  get provider_unavailable() { return t("authCallback.thisSignInMethodIsTemporarily"); },
  get oauth_failed() { return t("authCallback.somethingWentWrongDuringSignIn"); },
  get server_error() { return t("authCallback.somethingWentWrongOnOurSide"); },
};

export default function OAuthCallbackPage() {
  useLanguage();
  const router = useRouter();
  const { setToken, target } = useSession();
  const { toast } = useToast();
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const raw = window.location.hash.startsWith("#")
      ? window.location.hash.slice(1)
      : window.location.hash;
    const params = new URLSearchParams(raw);
    const token = params.get("token");
    const err = params.get("error");

    // Scrub the fragment from the address bar / history so the token does not
    // linger in the URL.
    window.history.replaceState(null, "", window.location.pathname);

    if (token) {
      setToken(token);
      toast({ kind: "success", title: t("authCallback.signedIn") });
      // An invitation link opened before signing in comes first.
      if (readPendingJoin()) router.replace("/join");
      else void resolvePostAuthDestination(createClient(target, token)).then((dest) => router.replace(dest));
      return;
    }

    setError(err ?? "oauth_failed");
  }, [router, setToken, toast, target]);

  if (error) {
    return (
      <div className="min-h-screen grid place-items-center px-4">
        <div className="w-full max-w-md space-y-4 text-center">
          <h1 className="text-lg font-semibold tracking-tight">{t("authCallback.signInFailed")}</h1>
          <p className="text-sm text-muted-foreground">
            {ERROR_COPY[error] ?? ERROR_COPY.oauth_failed}
          </p>
          <Button onClick={() => router.replace("/login")}>{t("authCallback.backToSignIn")}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen grid place-items-center text-sm text-muted-foreground">
      {t("authCallback.completingSignIn")}
    </div>
  );
}
