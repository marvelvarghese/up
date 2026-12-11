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
  /** Encrypted attachments (UP5): ciphertext only, keyed `<org uuid>/att_<hex>`.
   *  Absent where the account has no R2: the attachment routes answer 503. */
  ATTACHMENTS?: R2Bucket;
  /** Optional Web Push VAPID secrets (set by the workspace owner, never committed). */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** Test-only hook for intercepting outbound Web Push HTTP calls. */
  PUSH_FETCH?: typeof fetch;
  ENVIRONMENT: string;
}
