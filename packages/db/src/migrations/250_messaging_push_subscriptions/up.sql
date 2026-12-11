-- Web Push subscriptions (up-messenger UP5): one push subscription per active
-- device so messaging-worker can send a content-free wake-up push when an
-- envelope lands for a device with no open WebSocket. No message data, sender,
-- or conversation identifier is ever stored here.

CREATE TABLE IF NOT EXISTS messaging_push_subscriptions (
  device_id TEXT PRIMARY KEY REFERENCES messaging_devices(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messaging_push_subscriptions_org_user
  ON messaging_push_subscriptions (org_id, user_id);
