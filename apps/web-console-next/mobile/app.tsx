"use client";

import * as React from "react";
import { Providers } from "@/app/providers";
import { DEFAULT_APP_CONFIG, type AppConfig } from "@/lib/app-config";
import HomePage from "@/app/page";
import LoginPage from "@/app/login/page";
import OnboardingPage from "@/app/onboarding/page";
import JoinPage from "@/app/join/page";
import AuthCallbackPage from "@/app/auth/callback/page";
import NotFound from "@/app/not-found";
import WorkspaceLayout from "@/app/(up)/w/[orgSlug]/layout";
import { MobileRouterProvider, matchRoute, useMobileRouter } from "./router";
import { MobileNavigationSignal } from "./next-navigation";
import { startNativeShell } from "@/lib/up/native-shell";

/**
 * The messenger as one page, for the native app (up-mesh MS-2). The same
 * components the web build renders, chosen by `matchRoute` instead of
 * Next's file-system router. The console's admin pages are not in the app.
 */

declare const __UP_MOBILE_ENV__: Record<string, string>;

const config: AppConfig = {
  ...DEFAULT_APP_CONFIG,
  deployEnv: __UP_MOBILE_ENV__.NEXT_PUBLIC_DEPLOY_ENV || DEFAULT_APP_CONFIG.deployEnv,
};

function Screen() {
  const { location, replace } = useMobileRouter();
  const match = matchRoute(location.pathname);
  switch (match.route) {
    case "home":
      return <HomePage />;
    case "login":
      return <LoginPage />;
    case "onboarding":
      return <OnboardingPage />;
    case "join":
      return <JoinPage />;
    case "auth-callback":
      return <AuthCallbackPage />;
    case "workspace":
      return <WorkspaceLayout>{null}</WorkspaceLayout>;
    default:
      return <NotFoundOrHome onHome={() => replace("/")} />;
  }
}

function NotFoundOrHome({ onHome }: { onHome: () => void }) {
  // The app opens at whatever address the shell was last on; an address the
  // app does not have (an admin page from the web) goes home rather than 404.
  React.useEffect(() => {
    if (window.location.pathname.startsWith("/orgs")) onHome();
  }, [onHome]);
  return <NotFound />;
}

class NavigationBoundary extends React.Component<{ children: React.ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidUpdate(_: unknown, prev: { error: unknown }) {
    const { error } = this.state;
    if (error && error !== prev.error && error instanceof MobileNavigationSignal && error.kind === "redirect") {
      window.history.replaceState(null, "", error.href);
      window.dispatchEvent(new PopStateEvent("popstate"));
      this.setState({ error: null });
    }
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (error instanceof MobileNavigationSignal && error.kind === "not-found") return <NotFound />;
    if (error instanceof MobileNavigationSignal) return null;
    throw error;
  }
}

function styleNonce(): string | undefined {
  return document.querySelector('meta[name="up-style-nonce"]')?.getAttribute("content") ?? undefined;
}

export function MobileApp() {
  const nonce = React.useMemo(styleNonce, []);
  // The status bar, launch screen and back button of the native shell (UP-25).
  React.useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void startNativeShell().then((s) => {
      if (cancelled) s();
      else stop = s;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
  return (
    <MobileRouterProvider>
      <Providers config={config} {...(nonce ? { nonce } : {})}>
        <NavigationBoundary>
          <Screen />
        </NavigationBoundary>
      </Providers>
    </MobileRouterProvider>
  );
}
