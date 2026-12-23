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
  /** Mesh signing key (up-mesh MS-4): base64 PKCS#8 of an Ed25519 private key.
   *  Generated at deploy by tooling/deploy/mesh-signing-key.mjs when absent,
   *  never committed and never printed. Absent: the mesh routes answer 503. */
  MESH_SIGNING_KEY?: string;
  /** 32 random bytes, base64: seals a report's note and attached messages at rest (up-safety SF-2). Generated at deploy (tooling/deploy/reports-key.mjs). */
  REPORTS_KEY?: string;
  /** Test-only hook for intercepting outbound Web Push HTTP calls. */
  PUSH_FETCH?: typeof fetch;
  /**
   * Optional native push (up-mesh MS-12), set by the workspace owner, never
   * committed. APNs: the .p8 key (PEM), its id, the team id, the app's bundle
   * id as topic, and "sandbox" for development builds. FCM: the service
   * account's JSON.
   */
  APNS_KEY_P8?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_TOPIC?: string;
  APNS_ENVIRONMENT?: string;
  FCM_SERVICE_ACCOUNT?: string;
  /**
   * Optional relay for calls (up-calls CL-1), set by the workspace owner,
   * never committed: a Cloudflare Realtime TURN key's id and its secret.
   * Unset: the relay-credentials route answers "not_configured" and calls
   * connect only where a direct path exists.
   */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Test-only hook for intercepting the call to the relay's API. */
  TURN_FETCH?: typeof fetch;
  ENVIRONMENT: string;
}
