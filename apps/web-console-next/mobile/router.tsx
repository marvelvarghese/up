"use client";

import * as React from "react";

/**
 * The mobile build's router (up-mesh MS-2).
 *
 * Inside the Capacitor app every address is served the same `index.html`
 * (the native shell has no server to ask), so routing happens here, in
 * the page: one piece of state, the current location, kept in step with
 * `history`. The `next/navigation` and `next/link` shims read and move it,
 * so the messenger's components run unchanged.
 *
 * Pure parts (`matchRoute`, `layoutSegments`) are exported for the tests.
 */

export interface MobileLocation {
  pathname: string;
  search: string;
  hash: string;
}

export interface MobileRouter {
  location: MobileLocation;
  push(href: string): void;
  replace(href: string): void;
  back(): void;
  forward(): void;
  refresh(): void;
}

function readLocation(): MobileLocation {
  if (typeof window === "undefined") return { pathname: "/", search: "", hash: "" };
  const { pathname, search, hash } = window.location;
  return { pathname: normalisePath(pathname), search, hash };
}

/** `/w/acme/` and `/w/acme` are the same place; the root stays `/`. */
export function normalisePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.replace(/\/+$/, "") || "/";
  return pathname || "/";
}

const RouterContext = React.createContext<MobileRouter | null>(null);

export function MobileRouterProvider({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = React.useState<MobileLocation>(readLocation);

  React.useEffect(() => {
    const onPop = () => setLocation(readLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const router = React.useMemo<MobileRouter>(() => {
    const go = (href: string, mode: "push" | "replace") => {
      const url = new URL(href, window.location.href);
      if (url.origin !== window.location.origin) {
        window.location.assign(url.toString());
        return;
      }
      const target = `${url.pathname}${url.search}${url.hash}`;
      if (mode === "push") window.history.pushState(null, "", target);
      else window.history.replaceState(null, "", target);
      setLocation(readLocation());
      if (mode === "push" && !url.hash) window.scrollTo(0, 0);
    };
    return {
      location,
      push: (href) => go(href, "push"),
      replace: (href) => go(href, "replace"),
      back: () => window.history.back(),
      forward: () => window.history.forward(),
      refresh: () => setLocation(readLocation()),
    };
  }, [location]);

  return <RouterContext.Provider value={router}>{children}</RouterContext.Provider>;
}

export function useMobileRouter(): MobileRouter {
  const router = React.useContext(RouterContext);
  if (!router) throw new Error("useMobileRouter outside MobileRouterProvider");
  return router;
}

// ---------------------------------------------------------------------------
// The route table: the addresses the messenger has in the app.

export type RouteMatch =
  | { route: "home" | "login" | "onboarding" | "join" | "auth-callback"; params: Record<string, string> }
  | { route: "workspace"; params: { orgSlug: string } }
  | { route: "not-found"; params: Record<string, string> };

const STATIC_ROUTES: Record<string, RouteMatch["route"]> = {
  "/": "home",
  "/login": "login",
  "/onboarding": "onboarding",
  "/join": "join",
  "/auth/callback": "auth-callback",
};

export function matchRoute(pathname: string): RouteMatch {
  const path = normalisePath(pathname);
  const fixed = STATIC_ROUTES[path];
  if (fixed) return { route: fixed, params: {} } as RouteMatch;
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "w" && parts[1]) {
    let orgSlug = parts[1];
    try {
      orgSlug = decodeURIComponent(orgSlug);
    } catch {
      /* keep it as written */
    }
    return { route: "workspace", params: { orgSlug } };
  }
  return { route: "not-found", params: {} };
}

/**
 * What `useSelectedLayoutSegments()` answers inside `/w/[orgSlug]/layout`:
 * the segments below the workspace, still URL-encoded as Next gives them.
 */
export function layoutSegments(pathname: string): string[] {
  const parts = normalisePath(pathname).split("/").filter(Boolean);
  return parts[0] === "w" ? parts.slice(2) : [];
}

/** `useParams()`: the dynamic segments of the matched route, as Next gives them (encoded). */
export function routeParams(pathname: string): Record<string, string> {
  const parts = normalisePath(pathname).split("/").filter(Boolean);
  if (parts[0] !== "w" || !parts[1]) return {};
  const params: Record<string, string> = { orgSlug: parts[1] };
  if (parts[2] === "c" && parts[3]) params.chatId = parts[3];
  if (parts[2] === "settings" && parts[3]) params.section = parts[3];
  return params;
}
