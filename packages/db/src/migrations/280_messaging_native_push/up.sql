-- 280_messaging_native_push
-- Native push for the app (up-mesh MS-12): where to send a device's
-- content-free wake-up through Apple's (APNs) or Google's (FCM) push service,
-- beside the Web Push subscriptions (250) the browser uses.
-- Bounded context: messaging
-- Epic: up-mesh (MS5). Design: specs/epics/up-mesh/design.md §2.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- One row per device: the push token its platform gave it. The push itself
-- says only "New message": no sender, conversation or content.

CREATE TABLE IF NOT EXISTS messaging_native_push (
  device_id   TEXT  PRIMARY KEY REFERENCES messaging_devices(id) ON DELETE CASCADE,
  org_id      TEXT  NOT NULL,
  user_id     TEXT  NOT NULL,
  platform    TEXT  NOT NULL CHECK (platform IN ('apns', 'fcm')),
  token       TEXT  NOT NULL,
  updated_at  TEXT  NOT NULL
);

CREATE INDEX IF NOT EXISTS messaging_native_push_org_idx ON messaging_native_push (org_id);

-- table messaging_native_push: A device's APNs or FCM push token (up-mesh). Every query must scope by org_id.
-- column messaging_native_push.device_id: The device. Removed with the device, on revocation and with the account.
-- column messaging_native_push.org_id: The workspace the device is in.
-- column messaging_native_push.user_id: The member who owns the device.
-- column messaging_native_push.platform: apns or fcm.
-- column messaging_native_push.token: The push token the platform issued; opaque.
-- column messaging_native_push.updated_at: When the device last sent it.
