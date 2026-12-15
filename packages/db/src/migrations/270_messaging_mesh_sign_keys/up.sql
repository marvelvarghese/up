-- 270_messaging_mesh_sign_keys
-- The bridge (up-mesh MS-10): each device's Ed25519 public key for signing
-- what it sends into the offline mesh, kept with its mesh credential. When a
-- phone that has signal hands another member's queued envelope to the server
-- (POST …/mesh/bridge), the server checks the SENDER's signature with this
-- key, so the carrying phone can neither forge nor alter what it carries.
-- Bounded context: messaging
-- Epic: up-mesh (MS4). Design: specs/epics/up-mesh/design.md §8.
--
-- Forward-only: SQLite (and so D1) has no `ADD COLUMN IF NOT EXISTS`; re-run
-- safety is the runner's applied-ledger. Nullable: a credential issued before
-- this migration has no sign key, and the bridge refuses its envelopes until
-- the device asks for a fresh credential (it does so within a day).

ALTER TABLE messaging_mesh_credentials ADD COLUMN sign_key TEXT;

-- column messaging_mesh_credentials.sign_key: The device's Ed25519 public key for mesh envelopes, base64 of 32 bytes. Public; the private half never leaves the phone.
