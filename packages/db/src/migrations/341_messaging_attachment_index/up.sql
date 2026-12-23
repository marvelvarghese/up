-- 341_messaging_attachment_index
-- Who uploaded which attachment (up-hardening HD-9).
-- Bounded context: messaging
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- An attachment is ciphertext in R2 under `<org>/<att id>`, with its uploader
-- in the object's metadata. Deleting an account has to delete everything that
-- account uploaded, and finding it meant listing every object of every
-- workspace the person was in. This table is that answer, kept as uploads
-- happen: one row per attachment, no content, no key, no name.
--
-- Objects uploaded before this table existed are added by a scheduled
-- backfill that walks the bucket a page at a time and remembers where it got
-- to in messaging_attachment_backfill; until it has finished, account
-- deletion also looks the old way.

CREATE TABLE IF NOT EXISTS messaging_attachments (
  org_id            TEXT     NOT NULL,
  id                TEXT     NOT NULL,
  uploader_user_id  TEXT     NOT NULL,
  size              INTEGER  NOT NULL DEFAULT 0,
  created_at        TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  PRIMARY KEY (org_id, id)
);

-- Account deletion reads a person's uploads, in pages.
CREATE INDEX IF NOT EXISTS messaging_attachments_uploader_idx
  ON messaging_attachments (uploader_user_id, org_id, id);

CREATE TABLE IF NOT EXISTS messaging_attachment_backfill (
  bucket      TEXT  PRIMARY KEY,
  cursor      TEXT,
  done_at     TEXT,
  updated_at  TEXT  NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table messaging_attachments: One row per encrypted attachment in R2: which workspace, which id, who uploaded it. Every query must scope by org_id or by uploader.
-- column messaging_attachments.org_id: The workspace; the first part of the object's key.
-- column messaging_attachments.id: The attachment id (att_…); the second part of the object's key.
-- column messaging_attachments.uploader_user_id: The member who uploaded it. Only they can delete it, and it goes with their account.
-- column messaging_attachments.size: Bytes of ciphertext stored.
-- column messaging_attachments.created_at: When it was uploaded.
-- table messaging_attachment_backfill: How far the one-time walk of the attachments bucket has got. One row; no personal data.
-- column messaging_attachment_backfill.bucket: Always 'attachments'.
-- column messaging_attachment_backfill.cursor: The bucket listing's cursor for the next page; null before the first.
-- column messaging_attachment_backfill.done_at: When the walk finished; null while it has not.
-- column messaging_attachment_backfill.updated_at: When a page was last recorded.
