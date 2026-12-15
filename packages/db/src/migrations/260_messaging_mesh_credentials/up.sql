-- 260_messaging_mesh_credentials
-- Mesh credentials (up-mesh MS-4): the server's signed word that a device is
-- an active member's device in one workspace, so that phones with no network
-- can check each other before they open a mesh link.
-- Bounded context: messaging
-- Epic: up-mesh (MS2). Design: specs/epics/up-mesh/design.md §3.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- One row per device: the credential last issued to it. The credential itself
-- (the signed bytes) is not stored; it is rebuilt from these columns whenever
-- it is needed and is only ever handed to the device it names. `link_key` is
-- the device's Noise static PUBLIC key; the private half never leaves the phone.

CREATE TABLE IF NOT EXISTS messaging_mesh_credentials (
  device_id   TEXT  PRIMARY KEY REFERENCES messaging_devices(id) ON DELETE CASCADE,
  org_id      TEXT  NOT NULL,
  user_id     TEXT  NOT NULL,
  link_key    TEXT  NOT NULL,
  key_id      TEXT  NOT NULL,
  issued_at   TEXT  NOT NULL,
  expires_at  TEXT  NOT NULL
);

CREATE INDEX IF NOT EXISTS messaging_mesh_credentials_org_idx
  ON messaging_mesh_credentials (org_id, expires_at);

-- table messaging_mesh_credentials: The mesh credential last issued to each device (up-mesh). Every query must scope by org_id.
-- column messaging_mesh_credentials.device_id: The device the credential names. Deleted with the device.
-- column messaging_mesh_credentials.org_id: The workspace the credential is valid in.
-- column messaging_mesh_credentials.user_id: The member who owns the device.
-- column messaging_mesh_credentials.link_key: The device's Noise static public key, base64 of 32 bytes.
-- column messaging_mesh_credentials.key_id: Which server signing key signed it.
-- column messaging_mesh_credentials.issued_at: When it was issued.
-- column messaging_mesh_credentials.expires_at: When peers stop accepting it (14 days after issue).
