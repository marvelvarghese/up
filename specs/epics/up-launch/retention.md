# Up — data retention

How long the server keeps each kind of data, what removes it, and what goes
when a person deletes their account (up-launch LN-4). The privacy policy
(LN-3) is written from this page.

Message content never appears here: it is end-to-end encrypted in the
browser, and the server only ever holds ciphertext it cannot read.

## How retention is enforced

- **The retention sweep** runs every ten minutes on the messaging worker's
  Cron Trigger (`apps/messaging-worker/src/scheduled.ts`). It applies every
  rule in `packages/db/src/retention/index.ts`, in bounded batches, across the
  database the whole fleet shares, and logs only a count per table.
- **Mailboxes** (Durable Objects, one per device) delete envelopes when the
  device acknowledges them, drop any older than 30 days on their own alarm,
  and keep at most 10,000.
- **Leaving or being removed from a workspace** (up-hardening HD-8) ends
  what messaging holds for that person in that workspace: their devices
  there are revoked (the rows stay, revoked, so a device number is never
  reused and the device is on the mesh revocation list), and their prekeys,
  push registrations, mesh credentials, pending device links and Status are
  deleted; the envelopes waiting in their mailboxes are deleted; they are
  marked as having left its conversations. membership-worker tells
  messaging-worker when it happens, and the ten-minute sweep does the same
  for anyone that call did not reach.
- **Account deletion** (Settings → Delete account; `DELETE /v1/auth/account`)
  removes everything kept "while the account exists", below.

`tests/messaging-worker/src/account-deletion.test.ts` checks that every rule
in the code is listed on this page, that every table the migrations create
is listed on this page, and that the rules delete what they say and keep the
rest.

## What Up keeps, table by table

### Accounts and sign-in (identity)

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `identity_users` | email, name, about | while the account exists | account deletion |
| `identity_profile_photos` | the profile photo | while the account exists, or until replaced or removed | account deletion |
| `identity_auth_identities` | the sign-in identities (email) | while the account exists | account deletion |
| `identity_sessions` | one row per signed-in browser (token hashed) | until 30 days after it expires or is signed out | sweep; account deletion |
| `identity_login_challenges` | sign-in codes (hashed) | until 1 day after they expire | sweep; account deletion |
| `identity_phone_challenges` | text-message sign-in codes (hashed), the number they went to, the requesting IP (up-phone) | until 1 day after they expire | sweep; account deletion |
| `identity_security_events` | sign-in history (time, outcome, IP, browser) | 90 days | sweep; account deletion |
| `identity_service_principals`, `identity_api_keys` | API keys of a workspace (Up's console does not create them) | while the key exists | the workspace's admins |

### Workspaces and people (membership)

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `membership_organizations` | a workspace's name and slug | while the workspace has members | account deletion of its only member (name and slug replaced, marked deleted) |
| `membership_organization_members` | who is in which workspace | while the account exists | account deletion |
| `membership_role_assignments` | each member's role | while the account exists | account deletion |
| `membership_organization_invitations` | invitations: email invited, role, inviter | until 90 days after sending, once accepted, revoked or expired | sweep; account deletion (invitations to them) |

### Messaging

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `messaging_devices` | each device's public identity key, name, number | while the account exists (a revoked device's row stays so its number is never reused) | account deletion |
| `messaging_prekeys` | public prekeys | until 7 days after a one-time key is handed out; signed and last-resort keys while the device exists | sweep; account deletion |
| `messaging_push_subscriptions` | a device's Web Push endpoint | while the device is active | revocation; account deletion |
| `messaging_native_push` | a device's APNs or FCM push token (up-mesh) and, on an iPhone, its call push token (up-calls CL-4) | while the device is active | revocation; account deletion |
| `messaging_mesh_credentials` | the mesh credential last issued to a device: its Noise static public key, signing key id, times (up-mesh) | until 1 day after it expires (14 days after issue) | sweep; account deletion |
| `messaging_device_links` | a pending device link (ephemeral public keys, wrapped identity) | until it expires (minutes) | sweep; account deletion |
| `messaging_conversations` | a conversation's id, kind and creator | while it has a member | account deletion of its last member |
| `messaging_conversation_members` | who is in which conversation | while the account exists | account deletion |
| `messaging_conversation_invites` | a group's invite link: its token, the admin who made it and when (up-groups) | while the link is on | an admin resetting or turning it off; the group's deletion; account deletion of the admin who made it |
| `messaging_conversation_mutes` | which conversations a member has muted, and until when (up-flow) | until the mute ends or the member unmutes | sweep; account deletion |
| `messaging_blocks` | which members a member has blocked in a workspace, and when (up-safety) | until the member unblocks | the member unblocking; account deletion (of either person) |
| `messaging_reports` | a member's report of another member, or of a bot, to the workspace's owners: who, whom, the reason and when; and, sealed with a key the server holds only for reports, the reporter's note and the messages the reporter chose to attach from their own device. This is the only place the server holds message content, and only what a reporter chose to send (up-safety) | reports of a person or a message, 90 days after they were made; the note and attached messages are deleted sooner if an owner dismisses the report | sweep; an owner dismissing it (note and messages); account deletion (of either person) |
| `messaging_status_items` | Status ciphertext | 24 hours | sweep (and the Status sweep); account deletion |
| Mailbox envelopes (Durable Object storage) | message ciphertext waiting for a device | until acknowledged, at most 30 days | the Mailbox; revocation and account deletion delete a device's whole Mailbox |
| Mailbox call-push counts (Durable Object storage, `call_pushes`) | for each call push the Mailbox allowed: the caller's account id and the time (up-calls CL-4) | 10 minutes | the Mailbox, on the next call; revocation and account deletion delete a device's whole Mailbox |
| Backup transfers (R2, `up-attachments-<env>`, under `transfers/`) | a chat backup sealed under a key only the person's two devices have (up-backup) | until taken, at most 15 minutes | taking it; cancelling; opening another; found expired; account deletion |
| Attachments (R2, `up-attachments-<env>`) | attachment ciphertext, and its uploader's id in the object's metadata | while its message is kept | the uploader (`DELETE …/attachments/{id}`, sent by their device when their disappearing message expires); account deletion |
| `messaging_attachments` | one row per attachment: its workspace, its id, who uploaded it and its size (no content, no key, no name) | while the attachment exists | with the attachment: the uploader's delete; account deletion |
| `messaging_attachment_backfill` | how far the one-time walk of the attachments bucket has got (a listing cursor; no personal data) | always (one row) | — |

**Attachments** are encrypted in the browser; the key is only inside the
message, so the server cannot tell which message an attachment belongs to
and deletes on its uploader's word (up-messenger UP-20):

- **A disappearing message.** When the sender's own copy expires, their
  device deletes the attachment. Recipients' copies expire at about the same
  time. The device retries a failed delete while the page is open; one that
  never succeeds (offline at expiry, then the tab closed) leaves the file
  until the account is deleted.
- **Account deletion** deletes every attachment the account uploaded, in
  every workspace it had a device in, before the account's rows go.
- **Nothing else deletes one.** A message deleted "for me" keeps the file,
  because the other members still have the message. A photo's preview
  travels inside the message, never in R2.

The buckets have been bound in stage and prod since 2026-12-15 (up-messenger
UP-15, #42).

**Calls (up-calls) add no database table and keep no record of a call.** A call's set-up travels
as envelopes (the Mailbox rows above: the offer, the answer and the hang-up
wait like a message, at most 30 days, and are deleted on the device's ack);
the rest is never stored. `POST …/calls/relay-credentials` stores nothing and
writes no audit event. The note of a call in a thread lives only on the
member's devices. A relayed call's packets pass through Cloudflare Realtime
TURN, which is not Up's storage: Cloudflare sees the two IP addresses, the
times and the byte counts, under its own retention. To limit how often one
person can make a closed app ring, a device's Mailbox counts the call pushes
each caller caused in the last 10 minutes (the row above); the count names the
caller's account and a time, never the call, and is not a call log.

**Link previews keep nothing** (up-media MD-5). `POST /v1/link-preview` and
`POST /v1/link-preview/image` are answered by the edge itself: it fetches the
page (or its picture) a signed-in person's device asked about and returns
the title, description and picture. There is no table, no object and no
cache entry; the address is in the request's body, never in its path, and is
not written to a log line. The only thing recorded is the rate limiter's
counter for the account, which holds a number and expires in ten minutes.
The preview itself travels inside the encrypted message.

### Bots (up-bots)

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `bots_bots` | a bot's @username, name, description, owner, token hash | while the bot exists | its owner (Bot Studio → Delete) and account deletion: every column is scrubbed and only the bot's number stays, so it is never reused |
| `bots_commands` | a bot's command list | while the bot exists | the bot's deletion; account deletion |
| `bots_chats` | which people have a chat with which bot, and whether they hid it; since BT-10 the chat's place in the person's list: how many of the bot's messages are unread, and whether they pinned, muted or archived it | while the bot exists; the list state until the person clears the chat | the person clearing the chat; the bot's deletion (each chat's row goes once its messages have been cleared: at once for up to 200 chats, the rest within the ten-minute sweeps that follow); account deletion |
| `bots_ai` | an AI bot's instructions and knowledge, and its owner's AI key encrypted under the environment's key | while the bot exists | its owner (removing the key); the bot's deletion; account deletion |
| `bots_mcp`, `bots_access`, `bots_limits` | an AI bot's tool connections (their secrets encrypted), who may use it, its limits | while the bot exists | its owner; the bot's deletion; account deletion |
| `bots_blocks`, `bots_reports` | who blocked a bot; reports about a bot and their reason | while the bot exists | the person unblocking; the bot's deletion; account deletion |
| `bots_workspace_suspensions` | which workspace's owner suspended a bot, who and when (up-safety) | while the suspension lasts | an owner of that workspace lifting it; the bot's deletion |
| Bot chats (Durable Object storage) | the messages between a person and a bot (not end-to-end encrypted: the bot's owner reads them) | while the chat exists | the person clearing the chat; the bot's deletion; account deletion |
| Bot chat signals (the same Durable Object) | that a bot is typing; the text of a bot's answer to a button press (up-bots BT-9) | typing: 5 seconds; an answer's text: at most 1 minute | emptied when the time passes; the person clearing the chat |
| Bot update queues (Durable Object storage) | the updates waiting for a bot's code (messages people sent it), and where its webhook is with the webhook's secret | an update until the bot collects it, at most 24 hours; the webhook while the bot keeps it | the bot collecting; the bot's owner removing the webhook; the bot's deletion; account deletion |

### Mail (notifications)

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `notifications_notifications` | mail sent: address, template data (a sign-in code, an invitation link) | 30 days after it was queued | sweep; account deletion (mail to their address) |
| `notifications_notification_attempts` | delivery attempts of that mail | 30 days | sweep; account deletion |
| `notifications_notification_preferences` | mail preferences (Up's console sets none) | while the account exists | — |
| `notifications_notification_suppressions` | addresses that bounced or complained | while needed to stop sending to them | the operator |

### Workspace audit

| Table | What it holds | Kept | Removed by |
|---|---|---|---|
| `events_audit_entries` | what happened in a workspace and who did it (an opaque id, not an email) | 365 days | sweep |
| `events_event_log` | the events behind the audit entries | 365 days, once no audit entry refers to them | sweep |

A deleted account's opaque id stays in its workspaces' audit entries until
they age out: the record that "a member registered a device" is the
workspace's, and names no one once the account is gone.

### Platform tables Up does not use

These come from the baseline the product was built on. Up's console and
workers never write a person's data to them; they are listed so that nothing
in the database is unaccounted for, and are empty unless an operator uses the
baseline features directly.

| Table | Kept |
|---|---|
| `_migrations_applied` | always (the schema's own record) |
| `billing_billing_customers`, `billing_entitlements`, `billing_entitlement_decision_observations`, `billing_invoices`, `billing_plans`, `billing_subscriptions` | while the workspace exists |
| `config_feature_flags`, `config_secret_metadata`, `config_settings` | while the workspace exists |
| `integrations_connections`, `integrations_github_installations`, `integrations_inbound_deliveries`, `integrations_installation_tokens`, `integrations_repo_links` | while the integration exists |
| `metering_quota_definitions`, `metering_quota_violations`, `metering_usage_records`, `metering_usage_rollups` | while the workspace exists |
| `projects_projects`, `projects_environments` | while the workspace exists |
| `support_support_action_records` | while the workspace exists |
| `webhooks_webhook_endpoints`, `webhooks_webhook_subscriptions`, `webhooks_webhook_delivery_attempts`, `webhooks_webhook_dispatch_cursor` | while the endpoint exists |

## Deleting an account

The person types their email to confirm. Nothing is deleted while they are
the last owner of a workspace that still has other members: they make someone
else an owner first. Then, in order:

1. every device's Mailbox is revoked, which deletes every envelope waiting
   for it;
2. devices, prekeys, push subscriptions, device-link requests, Status items
   and conversation places are deleted, and conversations left with no
   member;
3. memberships, roles and invitations to their address are deleted, and
   workspaces where they were the only member are emptied and marked deleted;
4. sessions, sign-in codes and history, the mail sent to them, their sign-in
   identities, profile photo and the account itself are deleted.

Every step can be repeated safely, so a failure part-way is fixed by asking
again. What stays: messages already delivered, which live only on the other
members' devices; envelopes they sent that are still waiting in someone
else's Mailbox (ciphertext only that device can read, gone within 30 days);
and audit entries with their opaque id, until they age out.
