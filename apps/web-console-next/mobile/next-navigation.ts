"use client";

/**
 * `next/navigation` for the mobile build (up-mesh MS-2). Vite aliases the
 * module to this file, so the messenger's `useRouter`, `useParams`,
 * `usePathname`, `useSearchParams` and `useSelectedLayoutSegments` read the
 * in-page router instead of Next's. Only what the messenger uses is here.
 */

import * as React from "react";
import { layoutSegments, routeParams, useMobileRouter } from "./router";

export function useRouter() {
  const router = useMobileRouter();
  return React.useMemo(
    () => ({
      push: (href: string) => router.push(href),
      replace: (href: string) => router.replace(href),
      back: () => router.back(),
      forward: () => router.forward(),
      refresh: () => router.refresh(),
      prefetch: () => undefined,
    }),
    [router],
  );
}

export function usePathname(): string {
  return useMobileRouter().location.pathname;
}

export function useParams<T extends Record<string, string> = Record<string, string>>(): T {
  const pathname = usePathname();
  return React.useMemo(() => routeParams(pathname) as T, [pathname]);
}

export function useSearchParams(): URLSearchParams {
  const search = useMobileRouter().location.search;
  return React.useMemo(() => new URLSearchParams(search), [search]);
}

export function useSelectedLayoutSegments(): string[] {
  const pathname = usePathname();
  return React.useMemo(() => layoutSegments(pathname), [pathname]);
}

export class MobileNavigationSignal extends Error {
  constructor(
    readonly kind: "redirect" | "not-found",
    readonly href = "/",
  ) {
    super(kind);
  }
}

export function redirect(href: string): never {
  throw new MobileNavigationSignal("redirect", href);
}

export function notFound(): never {
  throw new MobileNavigationSignal("not-found");
}
