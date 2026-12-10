-- 231_messaging_status_items
-- Status: updates that disappear after 24 hours (up-messenger UP7, task UP-9).
-- Bounded context: messaging
-- Epic: up-messenger. Design: specs/epics/up-messenger/IMPLEMENTATION-STATUS.md (UP7).
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- A Status item is END-TO-END ENCRYPTED. The author's browser encrypts it
-- with a fresh random key and sends that key to every member device as an
-- ordinary pairwise-encrypted envelope (POST …/conversations/{cnv}/messages).
-- This table holds the ciphertext and the facts the server needs to serve
-- and expire it: who posted it, from which device, when, and how large. No
-- key, no plaintext, no caption, no colour, no kind: all of that is inside
-- the ciphertext. Nobody's views are recorded here or anywhere else.
--
-- Rows are gone 24 hours after they were posted: messaging-worker's cron
-- deletes expired rows every ten minutes, and every read filters on
-- expires_at, so an expired row is never served even before it is deleted.
--
-- No cross-context foreign keys: org_id and author_user_id are opaque
-- references to membership and identity, as everywhere else in this schema.

CREATE TABLE IF NOT EXISTS messaging_status_items (
  id                TEXT     PRIMARY KEY,
  org_id            TEXT     NOT NULL,
  author_user_id    TEXT     NOT NULL,
  author_device_id  TEXT     NOT NULL,
  ciphertext        TEXT     NOT NULL,
  size              INTEGER  NOT NULL,
  created_at        TEXT     NOT NULL,
  expires_at        TEXT     NOT NULL,

  CONSTRAINT messaging_status_items_size_check CHECK (size BETWEEN 1 AND 716800)
);

-- A workspace's live items, newest first: the list route, and the cap.
CREATE INDEX IF NOT EXISTS messaging_status_items_org_expires_idx
  ON messaging_status_items (org_id, expires_at);

-- One author's items in a workspace: the 30-item cap is counted on this.
CREATE INDEX IF NOT EXISTS messaging_status_items_org_author_idx
  ON messaging_status_items (org_id, author_user_id, expires_at);

-- The cron's sweep across every workspace.
CREATE INDEX IF NOT EXISTS messaging_status_items_expires_idx
  ON messaging_status_items (expires_at);

-- table messaging_status_items: A Status update as ciphertext. Every query must scope by org_id and filter expires_at > now.
-- column messaging_status_items.id: Status item UUID. Crosses the API as sts_<32 hex>.
-- column messaging_status_items.org_id: Owning workspace. Opaque reference, no cross-context FK.
-- column messaging_status_items.author_user_id: Subject id (usr_...) of the member who posted it.
-- column messaging_status_items.author_device_id: UUID of the device it was posted from (messaging_devices.id). The viewer's client needs it to know which session the key arrived on.
-- column messaging_status_items.ciphertext: The encrypted item as standard padded base64. Opaque to the server.
-- column messaging_status_items.size: Decoded ciphertext length in bytes, 1..716800 (700 KiB).
-- column messaging_status_items.created_at: When it was posted (ISO 8601, UTC, milliseconds).
-- column messaging_status_items.expires_at: created_at + 24 hours. Never served at or after this time.
