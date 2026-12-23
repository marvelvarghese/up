import type { MigrationManifest } from "./types.js";

export const manifest: MigrationManifest = {
  version: 1,
  migrations: [
    {
      id: "000_control_baseline",
      context: "control",
      path: "000_control/up.sql",
      checksum:
        "c7f11499fa82d6fd2baa1af7fc75eeb73cd7be252af2e56841509c66001d638b",
      description:
        "Baseline control migration — creates the migration tracking schema",
    },
    {
      id: "010_identity_core",
      context: "identity",
      path: "010_identity_core/up.sql",
      checksum:
        "e8275904e2c60c42c6c977c208acd857086c6b93b35f552fd10e41ca16607872",
      description:
        "Identity persistence foundation — users, auth identities, login challenges, sessions",
    },
    {
      id: "020_membership_core",
      context: "membership",
      path: "020_membership_core/up.sql",
      checksum:
        "857bbac3e351b71a2549e6639127611e0918a16a6efe94fe0edb8d12dc7392d5",
      description:
        "Membership persistence foundation — organizations, members, invitations, role assignments",
    },
    {
      id: "030_events_audit_core",
      context: "events",
      path: "030_events_audit_core/up.sql",
      checksum:
        "13c451ca150371f301a85c3a00b36689a6108f31da05c8d1a3fa64b3b1b6bfb4",
      description:
        "Events/audit persistence foundation — canonical event log and audit entry projections",
    },
    {
      id: "040_projects_core",
      context: "projects",
      path: "040_projects_core/up.sql",
      checksum:
        "f40bd14d98f399f0a0cfb6f82a5ac7be31792c74950e597bc90ffe6a6ead3949",
      description:
        "Projects persistence foundation — projects and environments tables with tenant isolation",
    },
    {
      id: "050_identity_security_events",
      context: "identity",
      path: "050_identity_security_events/up.sql",
      checksum:
        "e97f0dc7d4e7f3e246bbdd80f041a64a178949281e30c9e94ceb8a64d9472009",
      description:
        "Identity-owned security-event source facts — pre-organization user activity log",
    },
    {
      id: "060_identity_api_keys",
      context: "identity",
      path: "060_identity_api_keys/up.sql",
      checksum:
        "9adceb6281c2f88449415dceba7f387e16591ffbc115d6199a5efce4acf92aff",
      description:
        "Identity-owned service principals and API keys — org-bound automation actors and credential persistence",
    },
    {
      id: "070_config_settings_flags",
      context: "config",
      path: "070_config_settings_flags/up.sql",
      checksum:
        "0996c9c8e483b1aff84a2b17e4176eaa21316f3c9834070eaee78c23c0b18a48",
      description:
        "Config persistence foundation — scoped settings, feature flags, and secret metadata",
    },
    {
      id: "080_webhooks_core",
      context: "webhooks",
      path: "080_webhooks_core/up.sql",
      checksum:
        "c9157f4836d229b73dd3918b0b090fc776e0ba73727a876e37a2b6c1b098a38a",
      description:
        "Webhook persistence foundation — endpoints, subscriptions, and delivery attempts",
    },
    {
      id: "090_webhooks_delivery",
      context: "webhooks",
      path: "090_webhooks_delivery/up.sql",
      checksum:
        "79ea5500c1e5dff36f70ad6a3f63f4335c1423c4695ca0ac5b60942d6f20cce4",
      description:
        "Webhook delivery runtime — fixes event_id type, adds dispatch cursor and delivery indexes",
    },
    {
      id: "100_metering_foundation",
      context: "metering",
      path: "100_metering_foundation/up.sql",
      checksum:
        "f5448db51935ade1fab8670a27c1104d20b07d0003608550d1749a013f0ac6b9",
      description:
        "Metering persistence foundation — usage records, rollups, quota definitions, and quota violations",
    },
    {
      id: "110_billing_foundation",
      context: "billing",
      path: "110_billing_foundation/up.sql",
      checksum:
        "446e002fada272b2488c745eb855f49685e7f9899297c8df7e39f25ad591e06f",
      description:
        "Billing persistence foundation — provider-neutral plans, billing customers, subscriptions, invoices, and entitlements",
    },
    {
      id: "120_notifications_core",
      context: "notifications",
      path: "120_notifications_core/up.sql",
      checksum:
        "ca99fc52528d2697885776096ee0d0b2b46cab6c18ca37cfc6e46ed4cf0b4d59",
      description:
        "Notifications persistence foundation — preferences, notifications, attempts, suppressions",
    },
    {
      id: "130_webhook_secret_rotation_grace",
      context: "webhooks",
      path: "130_webhook_secret_rotation_grace/up.sql",
      checksum:
        "de5929da0705b34ae3ac94ce978705c857d232997f553ed4abd92996b9ba8134",
      description:
        "Dual-secret rotation window — adds previous_secret_{ciphertext,version,expires_at} for grace-period delivery signing",
    },
    {
      id: "140_support_action_records",
      context: "support",
      path: "140_support_action_records/up.sql",
      checksum:
        "4379358a3692ebc734c1125c3d21c00c023185f42572351d7366f3292388b4b3",
      description:
        "Support persistence foundation — append-only audited support-action ledger owned by the admin-support worker",
    },
    {
      id: "150_entitlement_decision_observations",
      context: "billing",
      path: "150_entitlement_decision_observations/up.sql",
      checksum:
        "51950b97f41b5b03107cf1414a068e5d2a82901331f00687aa647139f40043d5",
      description:
        "Entitlement-decision observability — append-only, counts-only observation table (org × entitlement key × outcome) owned by the billing context",
    },
    {
      id: "160_identity_user_last_org",
      context: "identity",
      path: "160_identity_user_last_org/up.sql",
      checksum:
        "ebfead333c9a5ccfdc782744eef2911ae9c63c70358a8fccecbd8b545a851806",
      description:
        "Per-user last-viewed organization preference (nullable slug hint on identity_users) backing the console's cross-device default landing",
    },
    {
      id: "170_membership_org_parent",
      context: "membership",
      path: "170_membership_org_parent/up.sql",
      checksum:
        "33e280e66b1752832a434fb122d41733e1c325faa443e819a8b402ca63995581",
      description:
        "Optional parent-organization pointer (nullable parent_org_id on membership_organizations) — the dormant seam for the saas-multi-org-billing epic; NULL = standalone, no behavior change",
    },
    {
      id: "180_integrations_foundation",
      context: "integrations",
      path: "180_integrations_foundation/up.sql",
      checksum:
        "f0a65edf90d7d63349628335ca80ddf825555b1686c4873aa4f75ab633b8f2bd",
      description:
        "Integrations persistence foundation (IG0, dormant) — provider-agnostic connections, GitHub installation facts, repo links with branch→environment maps, the durable inbound-delivery inbox, and the encrypted installation-token cache",
    },
    {
      id: "190_integrations_delivery_attribution",
      context: "integrations",
      path: "190_integrations_delivery_attribution/up.sql",
      checksum:
        "b5ffe67f60e3486b9c733146c375341e757145b5d4381475256f1399328d81a0",
      description:
        "Connection pointer on the inbound-delivery inbox (nullable connection_id + partial index) — lets the per-connection delivery log scope precisely; attributed by the IG2 cron drain",
    },
    {
      id: "200_messaging_devices_prekeys",
      context: "messaging",
      path: "200_messaging_devices_prekeys/up.sql",
      checksum:
        "ab829a89ab8170f30554b01e58444b5eebfeda53b4795f5f146bdedadd5dc27c",
      description:
        "Messaging persistence foundation (up-messenger UP2) — a member's devices and their public prekeys (signed, Kyber last-resort, EC and Kyber one-time); public keys only, as base64 text",
    },
    {
      id: "201_messaging_conversations",
      context: "messaging",
      path: "201_messaging_conversations/up.sql",
      checksum:
        "f5591b2e55cf1e04618c34fb27cd26adf597987f67b5b7d698c4bbeca5ddba4a",
      description:
        "Conversations and their members (up-messenger UP3) — which workspace a conversation is in, whether it is direct or a group, and who is in it; no title and no message: envelopes live only in each device's Mailbox Durable Object",
    },
    {
      id: "202_messaging_device_numbers",
      context: "messaging",
      path: "202_messaging_device_numbers/up.sql",
      checksum:
        "a764312eda8a7c379c1c15191dee32e24b0d826c2c6ef3ddc614fadca7ad2543",
      description:
        "Per-member device number on messaging_devices (up-messenger UP3) — the libsignal device id, 1..127, allocated at registration and never reused after revocation; backfills existing rows and adds the unique index",
    },
    {
      id: "210_membership_invitations_by_email",
      context: "membership",
      path: "210_membership_invitations_by_email/up.sql",
      checksum:
        "776d92fc98244a623086d0409fb45269f4c6f52b42f3d906581efaab4290221d",
      description:
        "Index on (email_lower, status) of invitations (up-messenger UP-6) — serves the cross-workspace lookup behind GET /v1/invitations/mine, which names no workspace",
    },
    {
      id: "220_billing_messenger_plan_limits",
      context: "billing",
      path: "220_billing_messenger_plan_limits/up.sql",
      checksum:
        "f28c344976e4876e61d0b9cae8ccb01b736ee4dd1c98189d7b87a953c75e9749",
      description:
        "Raise the free plan's already-materialized entitlement rows to the messenger's limits (up-messenger UP-6) — 100 members per workspace, 5 workspaces per account, multi-organization on; plan-sourced rows of free-plan workspaces only, upwards only",
    },
    {
      id: "230_identity_profile_about_photo",
      context: "identity",
      path: "230_identity_profile_about_photo/up.sql",
      checksum:
        "abed09225610359179f0d8520ae8d5efc95b173358b924ddf4c922e0e8ae5fc4",
      description:
        "A person's about line (identity_users.about, at most 140 characters) and profile photo (identity_profile_photos: one WebP or JPEG of at most 64 KiB per person, base64, with a content-hash version) (up-messenger UP7) — not end-to-end encrypted, readable by every member of a workspace the person belongs to",
    },
    {
      id: "231_messaging_status_items",
      context: "messaging",
      path: "231_messaging_status_items/up.sql",
      checksum:
        "dd9a8baebda0e496f52f1343ab702aa0d99a43e93631e2735075e1a1bd7d08bd",
      description:
        "Status items (up-messenger UP7) — end-to-end encrypted updates that expire 24 hours after posting: ciphertext, author, author device, size and times only; no key, no plaintext and no view records",
    },
    {
      id: "240_messaging_device_links",
      context: "messaging",
      path: "240_messaging_device_links/up.sql",
      checksum:
        "906d4f665548b6335d58c47c0a24f0fa65ce507fa080ae52b4b3230406bd90ad",
      description:
        "Device linking rendezvous table (up-messenger UP4) — short-lived code, public ephemeral ECDH keys and AES-256-GCM wrapped identity ciphertext; expires after 5 minutes",
    },
    {
      id: "250_messaging_push_subscriptions",
      context: "messaging",
      path: "250_messaging_push_subscriptions/up.sql",
      checksum:
        "3abc9bf6c563078d90a8fe0a383835136ab17a6e53d83cc1ca9d9cdf80f3d015",
      description:
        "Web Push subscriptions per active device (up-messenger UP5) — endpoint and public Web Push keys for content-free wake-up notifications; no message data",
    },
    {
      id: "260_messaging_mesh_credentials",
      context: "messaging",
      path: "260_messaging_mesh_credentials/up.sql",
      checksum:
        "bba6aa50826ab809752f59417002ffb652b3a1a59d14da2c5e305406aeecdd12",
      description:
        "Mesh credentials (up-mesh MS-4) — the server-signed statement that a device belongs to an active member of one workspace, rebuilt from these columns: device, workspace, member, the device's Noise static public key, signing key id and times; no private key",
    },
    {
      id: "270_messaging_mesh_sign_keys",
      context: "messaging",
      path: "270_messaging_mesh_sign_keys/up.sql",
      checksum:
        "1a5d2ccb09284ffb562f800c70a7fe996a0c7be7570f52792e038d125616f070",
      description:
        "The bridge (up-mesh MS-10) — each device's Ed25519 public key for signing what it sends into the offline mesh, kept with its mesh credential so the server can check the sender of an envelope another phone carried",
    },
    {
      id: "280_messaging_native_push",
      context: "messaging",
      path: "280_messaging_native_push/up.sql",
      checksum:
        "2e274e42b1d805734d762d610f5d179b1060b32f22275b094e529721dfb57a4d",
      description:
        "Native push (up-mesh MS-12) — a device's APNs or FCM token for content-free wake-ups of the native app, beside Web Push",
    },
    {
      id: "290_identity_phone",
      context: "identity",
      path: "290_identity_phone/up.sql",
      checksum:
        "9647bfcf56d7d2664fa04a2c2901a8f34e4bd02f32db8dcff348655fda5450df",
      description:
        "Sign in with a mobile number (up-phone PH-2) — texted six-digit codes, hashed, for a number that may not have an account yet; a number itself is an auth identity with provider 'phone'",
    },
    {
      id: "300_bots_core",
      context: "bots",
      path: "300_bots_core/up.sql",
      checksum:
        "73fae0d492a13fc67eaa24f5b1bbe5fa70b9390d56398f845b4c2baf09bd09b4",
      description:
        "Bots (up-bots BT-2) — the registry: a public @name ending in bot, its owner, profile and photo, its command menu, and the SHA-256 of its token (never the token)",
    },
    {
      id: "310_bots_chats",
      context: "bots",
      path: "310_bots_chats/up.sql",
      checksum:
        "664621d79c3690fa02350798662674fc1846dbb1e798e7729ed4a001b1bc39c1",
      description:
        "Bot chats (up-bots BT-3) — which people have a chat with which bot, the opaque number each bot knows a person by, and the last message for the chat list; the messages live in a Durable Object per chat",
    },
    {
      id: "320_bots_ai",
      context: "bots",
      path: "320_bots_ai/up.sql",
      checksum:
        "50262ea8f32eac8fb2445f6f46902790460d67e90978cd601c3efa56cb1b016c",
      description:
        "AI bots (up-bots BT-6) — how a bot answers with Claude: model, persona, greeting, knowledge, memory and effort, and the owner's Anthropic API key wrapped with AES-256-GCM (never returned)",
    },
    {
      id: "330_bots_mcp_access",
      context: "bots",
      path: "330_bots_mcp_access/up.sql",
      checksum:
        "0cdc5722e3ceab44c7070d1f98368238e16139c10f7eec30d02892f170225e15",
      description:
        "Tools and limits for bots (up-bots BT-7) — MCP connections restricted to allowed tools (server tokens wrapped), the numbers allowed to use a listed bot, per-person limits, blocks and reports",
    },
    {
      id: "340_identity_code_attempts",
      context: "identity",
      path: "340_identity_code_attempts/up.sql",
      checksum:
        "7afa32509756832f942cf0346deded1c81d686c591d94fba959a84bd18cc583d",
      description:
        "Sign-in codes that expire and lock (up-hardening HD-5) — a count of wrong tries on each emailed-code challenge, and an index for the daily budget of texted codes",
    },
    {
      id: "341_messaging_attachment_index",
      context: "messaging",
      path: "341_messaging_attachment_index/up.sql",
      checksum:
        "9bd7927043c67a9f7453b4fbc6686fa097980cb9897c2d6270d76c16fff9012f",
      description:
        "Who uploaded which attachment (up-hardening HD-9) — one row per encrypted attachment in R2, so deleting an account finds its uploads without listing a workspace's whole bucket; and where the one-time backfill of older uploads has got to",
    },
    {
      id: "342_retention_indexes",
      context: "identity",
      path: "342_retention_indexes/up.sql",
      checksum:
        "3b7c9ce519f9b6a4e302df9affc2ccd6b0d343a6d898dc04e056be8c6e1c6c0b",
      description:
        "Indexes for the retention sweep (up-hardening HD-9) — an index on the column each rule filters on, across identity, notifications, membership, messaging and events tables, and on texted sign-in codes, which join the sweep",
    },
    {
      id: "370_messaging_conversation_mutes",
      context: "messaging",
      path: "370_messaging_conversation_mutes/up.sql",
      checksum:
        "8488e738f9276ea93a43689858aac249e48f3448e887b7219a0bd1cd20b34232",
      description:
        "Muted conversations (up-flow FL-2) — which conversations a member has muted and until when, so the server leaves out the content-free push for a muted conversation",
    },
    {
      id: "380_messaging_conversation_invites",
      context: "messaging",
      path: "380_messaging_conversation_invites/up.sql",
      checksum:
        "b600e2d42c49b3d07d87f4dd8b5d230772366182d3ccf441cee77e6a8e0aa133",
      description:
        "Group invite links (up-groups GR-3) — the token that lets a member of the workspace join a group by link or QR code, who made it and when",
    },
    {
      id: "390_messaging_blocks",
      context: "messaging",
      path: "390_messaging_blocks/up.sql",
      checksum:
        "a60a4d7dfa3cef924c5e61e68626b5e3e221c59f87800e8e81c14c34f1f4684e",
      description:
        "Blocked people (up-safety SF-1) — which members a member has blocked in a workspace, so the server leaves the blocked person's direct messages out of the blocker's Mailboxes",
    },
    {
      id: "391_messaging_reports",
      context: "messaging",
      path: "391_messaging_reports/up.sql",
      checksum:
        "8ee94f82085fe3f6d65654950043ed836e7cce57a9a993024aba465378fcaa89",
      description:
        "Reports of a person, a message or a bot (up-safety SF-2) — what a member chose to tell their workspace's owners, kept 90 days",
    },
    {
      id: "392_bots_workspace_suspensions",
      context: "bots",
      path: "392_bots_workspace_suspensions/up.sql",
      checksum:
        "9fe9ce7db29251cdc42330862582c53d8e8504b764ae063cc713aa0ccbf4c397",
      description:
        "A bot suspended by a workspace's owner (up-safety SF-2) — which workspace, who and when, so an owner of that workspace can lift it",
    },
    {
      id: "400_messaging_native_push_voip",
      context: "messaging",
      path: "400_messaging_native_push_voip/up.sql",
      checksum:
        "dba11d0e805968aaf262fe0b62411bc2eec565a797c0a743171f7932355edaea",
      description:
        "Calls that ring when Up is closed (up-calls CL-4) — an iPhone's second push token (PushKit), the only one a call push is delivered to",
    },
    {
      id: "410_bots_chat_state",
      context: "bots",
      path: "410_bots_chat_state/up.sql",
      checksum:
        "b60f9dcd17ce2b66aff9b06025513b98c8c33fde97a675a0d58a7e4565e8c4af",
      description:
        "A bot chat's place in the chat list (up-bots BT-10) — its unread count, and whether the person pinned, muted or archived it",
    },
  ],
};
