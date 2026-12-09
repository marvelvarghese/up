-- 200_messaging_devices_prekeys
-- Messaging persistence foundation: devices and their public prekeys (UP2).
-- Bounded context: messaging
-- Epic: up-messenger (UP2, devices and keys). Design: specs/epics/up-messenger/design.md §1.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- The server is a key directory. Every key in these tables is a PUBLIC key or
-- a signature over one, uploaded by the browser that holds the private half.
-- No private key, no session state and no message ever reaches this database.
--
-- Key material is TEXT holding standard padded base64, the same bytes the API
-- carries. The server never interprets a key: it checks the decoded length and
-- hands the value back. Storing the wire form means a row round-trips through
-- D1 and through the migration runner with no BLOB encoding in between.
--
-- No cross-context foreign keys: org_id and user_id are opaque references to
-- membership and identity, as everywhere else in this schema.

-- ============================================================
-- Devices: one row per browser a member has registered in a workspace.
-- ============================================================

CREATE TABLE IF NOT EXISTS messaging_devices (
  id               TEXT     PRIMARY KEY,
  org_id           TEXT     NOT NULL,
  user_id          TEXT     NOT NULL,
  registration_id  INTEGER  NOT NULL,
  identity_key     TEXT     NOT NULL,
  name             TEXT     NOT NULL,
  last_seen_at     TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at       TEXT,
  created_at       TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  CONSTRAINT messaging_devices_registration_id_check CHECK (registration_id BETWEEN 1 AND 16380),
  CONSTRAINT messaging_devices_name_check CHECK (length(name) BETWEEN 1 AND 64)
);

-- A member's devices in a workspace, oldest first: the list route, the
-- identity-key rule at registration, and the bundle fetch all read this.
CREATE INDEX IF NOT EXISTS messaging_devices_member_idx
  ON messaging_devices (org_id, user_id, created_at, id);

-- The active set only, which is what every hot path asks for.
CREATE INDEX IF NOT EXISTS messaging_devices_member_active_idx
  ON messaging_devices (org_id, user_id)
  WHERE revoked_at IS NULL;

-- table messaging_devices: A member's registered devices. Every query must scope by org_id.
-- column messaging_devices.id: Device UUID. Crosses the API as dev_<32 hex>.
-- column messaging_devices.org_id: Owning workspace. Opaque reference, no cross-context FK.
-- column messaging_devices.user_id: The member's subject id (usr_...). Opaque reference, no cross-context FK.
-- column messaging_devices.registration_id: libsignal registration id, 1..16380.
-- column messaging_devices.identity_key: Public identity key, base64 of 33 bytes. One per member, shared by their active devices.
-- column messaging_devices.name: Member-chosen label, 1..64 characters.
-- column messaging_devices.last_seen_at: Last time the device registered or uploaded prekeys.
-- column messaging_devices.revoked_at: Set when the device is revoked. Revoked devices get no bundles and keep their row.

-- ============================================================
-- Prekeys: the public keys a sender needs to start a session with a device.
--   signed             one current key per device, signed by the identity key
--   kyber_last_resort  one current key per device, reused when one-time Kyber keys run out
--   one_time           EC one-time keys, each handed out at most once
--   kyber_one_time     Kyber one-time keys, each handed out at most once
-- ============================================================

CREATE TABLE IF NOT EXISTS messaging_prekeys (
  device_id    TEXT     NOT NULL REFERENCES messaging_devices(id) ON DELETE CASCADE,
  kind         TEXT     NOT NULL,
  key_id       INTEGER  NOT NULL,
  public_key   TEXT     NOT NULL,
  signature    TEXT,
  consumed_at  TEXT,
  created_at   TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  PRIMARY KEY (device_id, kind, key_id),

  CONSTRAINT messaging_prekeys_kind_check CHECK (kind IN ('signed', 'kyber_last_resort', 'one_time', 'kyber_one_time')),
  CONSTRAINT messaging_prekeys_key_id_check CHECK (key_id BETWEEN 1 AND 2147483647),
  -- EC one-time keys are unsigned. Every other kind carries a signature.
  CONSTRAINT messaging_prekeys_signature_check CHECK ((kind = 'one_time') = (signature IS NULL)),
  -- Only one-time kinds are ever consumed.
  CONSTRAINT messaging_prekeys_consumed_check CHECK (consumed_at IS NULL OR kind IN ('one_time', 'kyber_one_time'))
);

-- The keys still available to hand out, per device and kind: the consume
-- statement and the count route read only this.
CREATE INDEX IF NOT EXISTS messaging_prekeys_available_idx
  ON messaging_prekeys (device_id, kind, key_id)
  WHERE consumed_at IS NULL;

-- table messaging_prekeys: Public prekeys per device. Reached only through a device row that was scoped by org_id.
-- column messaging_prekeys.device_id: Owning device. Same-context FK, rows go with the device.
-- column messaging_prekeys.kind: signed, kyber_last_resort, one_time or kyber_one_time.
-- column messaging_prekeys.key_id: The id the client assigned, 1..2147483647, unique per device and kind.
-- column messaging_prekeys.public_key: Public key, base64. 33 bytes for EC kinds, 1569 bytes for Kyber kinds.
-- column messaging_prekeys.signature: Signature by the identity key, base64 of 64 bytes. NULL for one_time.
-- column messaging_prekeys.consumed_at: Set by the statement that hands a one-time key out. A consumed key is never returned again.
