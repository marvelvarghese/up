// Who Studio talks to, and as whom (up-bots BT-5).
//
// The API is the environment's api-edge, found from Studio's own host
// (up-bot-studio-<env>.<account>.workers.dev); anywhere else (local dev) it is
// stage. The session is the same bearer session the messenger uses, kept in
// this site's own storage, so signing in here is signing in to Up.

import { t } from "./i18n";
import { Up, UpError } from "@saas/sdk";

import { environmentOf } from "./where";

export { environmentOf, type Env } from "./where";

export const where = environmentOf(typeof location === "undefined" ? "" : location.host);

const TOKEN_KEY = "up.studio.token";

export function savedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the session lasts this tab */
  }
}

export function client(token: string | null): Up {
  return new Up({ baseUrl: where.api, ...(token ? { auth: { kind: "bearer" as const, token } } : {}) });
}

/** A message for a failed call: the server's, or a plain one when it never answered. */
export function problemOf(err: unknown): string {
  if (err instanceof UpError) return err.message;
  return t("studio.couldntReachUpCheckYourConnection");
}

export function codeOf(err: unknown): string | null {
  return err instanceof UpError ? err.code : null;
}
