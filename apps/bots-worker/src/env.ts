export interface Env {
  PLATFORM_DB?: D1Database;
  /** One Durable Object per person and bot: the chat's messages (BT-3). */
  BOT_CHAT?: DurableObjectNamespace;
  /** One Durable Object per bot: its pending updates (BT-3, read by the Bot API in BT-4). */
  BOT_INBOX?: DurableObjectNamespace;
  ENVIRONMENT: string;
}
