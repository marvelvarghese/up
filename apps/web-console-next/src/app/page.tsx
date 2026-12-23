"use client";

import { useLanguage } from "@/lib/i18n/react";
import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { readStoredToken } from "@/lib/session";
import { readLastOrgSlug, defaultOrgDestination } from "@/lib/last-org";
import { Landing } from "@/components/legal/landing";

/**
 * App entry. A signed-in visitor goes to their last-used org (if remembered)
 * so returning visits land in a working org scope; otherwise to /onboarding,
 * which forwards to an existing org or creates the first one. Anyone else
 * sees the landing page (up-launch LN-3), which leads to /login. localStorage
 * is client-only, so this resolves on the client and replaces history (no
 * extra entry).
 */
export default function HomePage() {
  useLanguage();
  const router = useRouter();
  const [visitor, setVisitor] = React.useState(false);
  React.useEffect(() => {
    if (readStoredToken()) router.replace(defaultOrgDestination(readLastOrgSlug()));
    else setVisitor(true);
  }, [router]);

  if (visitor) return <Landing />;
  return (
    <div className="grid min-h-screen place-items-center text-sm text-muted-foreground">
      {t("common.loading2")}
    </div>
  );
}
