export interface Env {
  /** The platform D1 database: `messaging_devices`, `messaging_prekeys`, and
   *  the events tables the audit trail is appended to. */
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
