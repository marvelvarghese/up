/**
 * The app with no network (up-flow FL-6): what the page does, beside the
 * service worker (public/sw.js), so that Up opens and moves between chats
 * with nothing but what is on the device.
 *
 * - The worker is told which page and which files this visit loaded, because
 *   the visit that installs a worker loads before the worker is in control.
 * - The shell takes its view from the address (`pathSegments`), not from the
 *   router's tree: the copy of the app's page the worker answers offline was
 *   rendered for one address, and has to show whichever one was asked for.
 * - With no network, a link inside the workspace changes the address in
 *   place (`offlineLinkHref`), since the router would ask the server for the
 *   next page's data.
 */

/** The segments after `/w/{workspace}` in a pathname, as the workspace layout's selected segments would be. */
export function pathSegments(pathname: string, orgSlug: string): string[] {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts[0] !== "w" || parts.length < 2) return [];
  // The slug may reach here as written in the address or decoded: either is this workspace.
  if (plain(parts[1]!) !== plain(orgSlug)) return [];
  return parts.slice(2);
}

function plain(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

interface AnchorLike {
  href: string;
  target: string;
  hasAttribute(name: string): boolean;
}

/**
 * Where a click on a link should take the app in place, or null to leave the
 * click alone: only a plain click, on a link to this origin's pages of the
 * same workspace.
 */
export function offlineLinkHref(event: ClickLike, anchor: AnchorLike | null, origin: string, orgSlug: string): string | null {
  if (!anchor || event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const base = `/w/${encodeURIComponent(orgSlug)}`;
  if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The static files this page loaded from its own origin (what the worker should keep when there is no published list). */
export function loadedStaticPaths(entries: readonly { name: string }[], origin: string): string[] {
  const out = new Set<string>();
  for (const entry of entries) {
    try {
      const url = new URL(entry.name);
      if (url.origin === origin && (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/"))) out.add(url.pathname);
    } catch {
      /* not a URL */
    }
  }
  return [...out];
}

/**
 * Tell the service worker what this visit loaded, once it is in charge.
 * Nothing happens without a worker (a browser that has none, the WebKit test
 * projects, the native apps).
 */
export async function tellWorkerWhatLoaded(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const worker = registration.active;
    if (!worker) return;
    worker.postMessage({ type: "up-keep-page", path: window.location.pathname });
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    worker.postMessage({ type: "up-keep-files", paths: loadedStaticPaths(entries, window.location.origin) });
  } catch {
    /* no worker: the app still works online */
  }
}

/**
 * For the panic wipe: the worker drops what it keeps and stops keeping, and
 * is unregistered, so the pages that follow load with no worker and nothing
 * is written back after the wipe has emptied the caches.
 */
export async function forgetWorker(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: "up-forget" });
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  } catch {
    /* no worker to forget */
  }
}
