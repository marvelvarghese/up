-- 202_messaging_device_numbers
-- A small per-member number for every device (UP3).
-- Bounded context: messaging
-- Epic: up-messenger (UP3). Design: specs/epics/up-messenger/design.md §1.
--
-- libsignal addresses a device as (name, device id) where the device id is
-- 1..127. The client uses (member's subject id, device_number). The device's
-- UUID (dev_...) stays the server's id for routes and mailboxes.
--
-- The number is allocated by the server at registration: the smallest number
-- in 1..127 that this member has never held in this workspace. Revoked
-- devices count, so a number is never reused and a session someone still
-- holds with a revoked device can never address a new one.
--
-- 0 is "not assigned" and exists only between the ALTER and the backfill
-- below; registration always writes 1..127. There is no upper CHECK because
-- the backfill may have to number more than 127 historical rows for one
-- member (see below), and SQLite cannot add a table constraint afterwards.
-- Additive. Like every ADD COLUMN migration here it is applied once.

ALTER TABLE messaging_devices ADD COLUMN device_number INTEGER NOT NULL DEFAULT 0;

-- Backfill: number each member's existing devices 1, 2, 3 ... with ACTIVE
-- devices first (a member has at most ten), then revoked ones, each group
-- oldest first. If a member somehow has more than 127 rows, only revoked
-- devices land past 127: nobody addresses those, and they still occupy
-- distinct numbers so the unique index below holds.
UPDATE messaging_devices
SET device_number = (
  SELECT COUNT(*)
  FROM messaging_devices o
  WHERE o.org_id = messaging_devices.org_id
    AND o.user_id = messaging_devices.user_id
    AND (
      (o.revoked_at IS NULL) > (messaging_devices.revoked_at IS NULL)
      OR (
        (o.revoked_at IS NULL) = (messaging_devices.revoked_at IS NULL)
        AND (
          o.created_at < messaging_devices.created_at
          OR (o.created_at = messaging_devices.created_at AND o.id <= messaging_devices.id)
        )
      )
    )
)
WHERE device_number = 0;

-- One number per member per workspace, for ever. Registration picks the
-- number in the same statement that inserts the row, so this index is the
-- backstop, not the mechanism.
CREATE UNIQUE INDEX IF NOT EXISTS messaging_devices_member_number_idx
  ON messaging_devices (org_id, user_id, device_number);

-- column messaging_devices.device_number: The device's number among this member's devices in this workspace, 1..127, never reused after revocation. The libsignal device id. 0 only transiently during this migration.
