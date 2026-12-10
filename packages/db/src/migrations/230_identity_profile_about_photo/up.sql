-- 230_identity_profile_about_photo
-- A person's "about" line and profile photo (up-messenger UP7, task UP-9).
-- Bounded context: identity
-- Epic: up-messenger. Design: specs/epics/up-messenger/IMPLEMENTATION-STATUS.md (UP7).
--
-- Neither is end-to-end encrypted, exactly as on WhatsApp: the server stores
-- them and every member of a workspace the person belongs to may read them
-- (risk UP-N). Message content never comes near these tables.
--
-- The photo is small by rule (a square WebP or JPEG of at most 64 KiB, its
-- magic bytes checked by identity-worker), so it lives in D1 rather than in
-- R2, which the deploy credentials cannot reach (risk UP-G). It is kept as
-- standard base64 text: the repository's D1 executor binds JavaScript
-- primitives only. 64 KiB is at most 87,384 characters, far below D1's 2 MB
-- row limit.
--
-- Additive. Like every ADD COLUMN migration here it is applied once.

ALTER TABLE identity_users ADD COLUMN about TEXT NOT NULL DEFAULT '';

-- column identity_users.about: The person's about line: plain text, at most 140 characters, empty by default. Readable by every member of a workspace they belong to.

CREATE TABLE IF NOT EXISTS identity_profile_photos (
  user_id       TEXT     PRIMARY KEY REFERENCES identity_users(id) ON DELETE CASCADE,
  content_type  TEXT     NOT NULL,
  data          TEXT     NOT NULL,
  size          INTEGER  NOT NULL,
  version       TEXT     NOT NULL,
  updated_at    TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  CONSTRAINT identity_profile_photos_type_check CHECK (content_type IN ('image/webp', 'image/jpeg')),
  CONSTRAINT identity_profile_photos_size_check CHECK (size BETWEEN 1 AND 65536)
);

-- table identity_profile_photos: One profile photo per person, or no row. Not encrypted: readable by every member of a workspace the person belongs to.
-- column identity_profile_photos.user_id: The person (identity_users.id). The row goes with the account.
-- column identity_profile_photos.content_type: image/webp or image/jpeg, as the magic bytes said at upload.
-- column identity_profile_photos.data: The image bytes as standard padded base64.
-- column identity_profile_photos.size: Decoded length in bytes, 1..65536.
-- column identity_profile_photos.version: First 32 hex characters of the SHA-256 of the bytes. Changes with the picture; the photo URL carries it and the ETag is it.
-- column identity_profile_photos.updated_at: When the photo was last replaced.
