export interface Env {
  /** The platform D1 database: `messaging_devices`, `messaging_prekeys`,
   *  `messaging_conversations`, `messaging_conversation_members`, and the
   *  events tables the audit trail is appended to. No envelope is ever here. */
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  /** One Mailbox Durable Object per device (./mailbox.ts): the only place an
   *  envelope is stored, and the device's socket. */
  MAILBOX?: DurableObjectNamespace;
  ENVIRONMENT: string;
}
