export interface Env {
  PLATFORM_DB?: D1Database;
  POLICY_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  NOTIFICATIONS_WORKER?: Fetcher;
  /**
   * identity-worker, for one thing only: turning user ids into names and
   * emails for the workspace directory and for "invited by" (up-messenger
   * UP-6). One batched call per request; see ./identity-client.ts.
   */
  IDENTITY_WORKER?: Fetcher;
  /**
   * messaging-worker, for one thing only: saying that a person's membership
   * of a workspace has ended (up-hardening HD-8); see ./messaging-client.ts.
   */
  MESSAGING_WORKER?: Fetcher;
  /**
   * The web app's origin in this environment (`https://…`, no path), which the
   * join link in an invitation email is built on. Absent or malformed, the
   * email goes out without a link and says to sign in instead.
   */
  CONSOLE_ORIGIN?: string;
  ENVIRONMENT: string;
  DEBUG_DELIVERY?: string;
  /** M0 / Solo profile switch — see ./solo-mode.ts. */
  SOLO_MODE?: string;
}
