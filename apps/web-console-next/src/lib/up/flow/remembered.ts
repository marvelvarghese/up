/**
 * What the app needs to start with no network (up-flow FL-6), remembered
 * from the last time it started with one: who the member is, their
 * workspaces, and the people in each.
 *
 * These are answers the app already holds in memory while it runs; keeping
 * the last of each on the device is what lets it open offline. They are kept
 * in the browser's local storage, beside the session, and go with it: signing
 * out and the panic wipe remove them. Messages and keys are not here; they
 * have their own sealed stores.
 */

const PREFIX = "up.remembered.v1.";

export type RememberedKind = "profile" | "orgs" | "people";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function keyOf(kind: RememberedKind, scope: string): string {
  return `${PREFIX}${kind}.${scope}`;
}

/** Keep the latest answer. `scope` tells two workspaces' people apart; "" where there is one answer. */
export function remember(kind: RememberedKind, scope: string, value: unknown, store: Storage | null = storage()): void {
  if (!store) return;
  try {
    store.setItem(keyOf(kind, scope), JSON.stringify(value));
  } catch {
    /* storage full or refused: the app simply needs the network next time */
  }
}

export function recall<T>(kind: RememberedKind, scope: string, store: Storage | null = storage()): T | null {
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(kind, scope));
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

/** Forget everything remembered here: on sign-out. */
export function forgetRemembered(store: Storage | null = storage()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    /* nothing to forget */
  }
}

/** A request that never reached the server, as the API layer reports it. */
export function isUnreachable(error: { code: string } | null | undefined): boolean {
  return error?.code === "network_error";
}

/**
 * The answer to show: the server's when it answered; the remembered one when
 * the server could not be reached at all (the request failed on the way, or
 * was not even tried because the device says it is offline: then there is no
 * answer, nothing loading and no error). Any other failure (signed out, no
 * longer a member) stays a failure: what is remembered never overrules the
 * server.
 *
 * `wasOffline` is what this returned as `offline` the last time: once the
 * remembered answer is being shown, asking the server again does not take it
 * away ("loading") until the server has actually answered. Without that, a
 * retry with no network would blank the app each time it was tried.
 */
export function withRemembered<T>(
  live: { data: T | null; loading: boolean; error: { code: string; message: string } | null },
  remembered: T | null,
  wasOffline = false,
): { data: T | null; loading: boolean; error: { code: string; message: string } | null; offline: boolean } {
  if (live.data !== null) return { ...live, offline: false };
  const unreachable = isUnreachable(live.error) || (live.error === null && (!live.loading || wasOffline));
  if (remembered !== null && unreachable) return { data: remembered, loading: false, error: null, offline: true };
  return { ...live, offline: false };
}
