"use client";

import { LanguageProvider } from "@/lib/i18n/react";
import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { AppearanceEffect } from "@/components/up/appearance-settings";
import { setNonce } from "get-nonce";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider, useSession } from "@/lib/session";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setAppConfig, type AppConfig } from "@/lib/app-config";

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Stale-while-revalidate: cached data paints instantly on navigation
        // and revalidates in the background. gcTime keeps it around between
        // visits. Conservative focus refetch to avoid surprise spinners.
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  });
}

/**
 * Clear the query cache when the auth token changes (login/logout/token swap)
 * so a new identity never reads the previous one's cached data.
 */
function CacheResetOnAuthChange() {
  const { token } = useSession();
  const qc = React.useContext(QueryClientCtx);
  const prev = React.useRef(token);
  React.useEffect(() => {
    if (prev.current !== token) {
      prev.current = token;
      qc?.clear();
    }
  }, [token, qc]);
  return null;
}

const QueryClientCtx = React.createContext<QueryClient | null>(null);

export function Providers({ config, nonce, children }: { config: AppConfig; nonce?: string; children: React.ReactNode }) {
  // Install the runtime config the root layout resolved on the server
  // (saas-console-artifact CA1) before anything below reads it: the session's
  // state initializers pick the API target and storage keys from it on this
  // very render. Idempotent, so re-renders are harmless.
  setAppConfig(config);
  // HD-1: the scroll lock behind every dialog (react-remove-scroll) inserts a
  // <style> element and takes its nonce from get-nonce; without it the strict
  // policy refuses that style. Set before any dialog can open.
  if (nonce) setNonce(nonce);

  // One QueryClient for the app lifetime (survives re-renders, not re-created).
  const [queryClient] = React.useState(makeQueryClient);

  // HD-2: no `disableTransitionOnChange`. It inserts a <style> on every theme
  // change, and WebKit refuses that style under the strict policy even with
  // the nonce on it. Without it a theme switch shows a brief colour
  // transition and no browser needs an inline stylesheet.
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem {...(nonce ? { nonce } : {})}>
      <QueryClientProvider client={queryClient}>
        <QueryClientCtx.Provider value={queryClient}>
          <SessionProvider>
            <CacheResetOnAuthChange />
            <AppearanceEffect />
            <ToastProvider>
              {/* The baseline console's command palette is not mounted: it
                  navigated to projects, API keys and the rest, which the
                  messenger no longer offers (up-messenger UP2). */}
              <LanguageProvider>
                <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
              </LanguageProvider>
            </ToastProvider>
          </SessionProvider>
        </QueryClientCtx.Provider>
      </QueryClientProvider>
    </NextThemesProvider>
  );
}
