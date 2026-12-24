-- 400_messaging_native_push_voip
-- Calls that ring when Up is closed (up-calls CL-4): an iPhone has two push
-- tokens. The one already kept (280) is for notifications; the second, from
-- PushKit, is the only one Apple delivers a call push to. Android's one FCM
-- token serves both and leaves this column empty.
-- Bounded context: messaging
-- Epic: up-calls (CL-4). Design: specs/epics/up-calls/design.md §6.
--
-- Forward-only: SQLite (and so D1) has no `ADD COLUMN IF NOT EXISTS`; re-run
-- safety is the runner's applied-ledger. Nullable: a device registered before
-- this migration, or an Android device, has none, and gets the ordinary
-- content-free push for a call instead.

ALTER TABLE messaging_native_push ADD COLUMN voip_token TEXT;

-- column messaging_native_push.voip_token: An iPhone's PushKit (VoIP) token, where a call push is sent; opaque. Null for Android and for an app that has not sent one.
