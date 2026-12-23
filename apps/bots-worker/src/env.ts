export interface Env {
  PLATFORM_DB?: D1Database;
  /** One Durable Object per person and bot: the chat's messages (BT-3). */
  BOT_CHAT?: DurableObjectNamespace;
  /** One Durable Object per bot: its pending updates (BT-3, read by the Bot API in BT-4). */
  BOT_INBOX?: DurableObjectNamespace;
  /** 32 random bytes, base64: wraps bot owners' Anthropic API keys (BT-6). Generated at deploy (tooling/deploy/bot-secrets-key.mjs). */
  BOT_SECRETS_KEY?: string;
  /** identity-worker, for the verified numbers of a person writing to a listed bot (BT-7). */
  IDENTITY_WORKER?: Fetcher;
  /** membership-worker and policy-worker, for a workspace owner suspending a member's bot (up-safety SF-2). */
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
