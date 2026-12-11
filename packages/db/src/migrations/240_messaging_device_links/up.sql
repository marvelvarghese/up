-- Device linking (up-messenger UP4): short-lived rendezvous for a member's
-- second browser to receive its wrapped identity key pair from an existing
-- device. The server holds only public ephemeral keys and AES-256-GCM
-- ciphertext (`wrapped_identity`), never the private identity key.

CREATE TABLE IF NOT EXISTS messaging_device_links (
  code TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ephemeral_public_key TEXT NOT NULL,
  device_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved')),
  approver_ephemeral_public_key TEXT,
  wrapped_identity TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_messaging_device_links_org_user
  ON messaging_device_links (org_id, user_id, expires_at);
