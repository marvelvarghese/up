"use client";

import { appConfig } from "@/lib/app-config";
import { parseJoinFragment, type JoinTarget } from "./routes";

/**
 * An invitation link opened while signed out: the target waits here, in this
 * tab's sessionStorage, while the person signs in, and is cleared when it is
 * used. It never goes in a URL the server sees.
 */
const key = (): string => `${appConfig().storagePrefix}.join`;

export function stashPendingJoin(target: JoinTarget): void {
  try {
    window.sessionStorage.setItem(key(), `org=${target.orgId}&token=${target.token}`);
  } catch {
    /* without sessionStorage the person opens the link again after signing in */
  }
}

export function readPendingJoin(): JoinTarget | null {
  if (typeof window === "undefined") return null;
  try {
    return parseJoinFragment(window.sessionStorage.getItem(key()));
  } catch {
    return null;
  }
}

export function clearPendingJoin(): void {
  try {
    window.sessionStorage.removeItem(key());
  } catch {
    /* nothing to clear */
  }
}
