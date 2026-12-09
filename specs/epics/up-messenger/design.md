# up-messenger — design

## 1. The resources

Reused from the baseline, unchanged: the account and its session (identity),
the workspace and its members and invites (membership). A conversation lives
inside one workspace; only its members can be added to it.

New, all owned by `apps/messaging-worker`.

```
device                               D1
  id                text     dev_… , unique
  org_id            uuid     the workspace
  user_id           uuid     the member
  registration_id   int      libsignal registration id
  identity_key      blob     public identity key (one per member, shared by their devices)
  name              text     "Chrome on Mac"
  last_seen_at      timestamptz
  revoked_at        timestamptz null
  created_at        timestamptz

prekey                               D1
  device_id         text     dev_…
  kind              text     signed | kyber_last_resort | one_time | kyber_one_time
  key_id            int
  public_key        blob
  signature         blob null        signed and kyber keys carry one
  consumed_at       timestamptz null one-time kinds only
  unique (device_id, kind, key_id)

conversation                         D1
  id                text     cnv_…
  org_id            uuid
  kind              text     direct | group
  created_by        uuid
  created_at        timestamptz
  -- no title column: a group's name is encrypted client state

conversation_member                  D1
  conversation_id   text
  user_id           uuid
  role              text     admin | member
  joined_at         timestamptz
  left_at           timestamptz null

envelope                             Mailbox Durable Object (SQLite), one object per device
  id                text     env_… , server-assigned, ordered
  conversation_id   text
  sender_device_id  text
  type              int      prekey message | message | sender-key message | sender-key distribution
  ciphertext        blob     opaque to the server
  received_at       timestamptz
  -- deleted on the recipient's ack; an alarm drops anything older than 30 days

attachment                           R2 object + D1 row (UP5)
  id                text     att_…
  org_id            uuid
  size              int
  created_by        uuid
  -- the object is AES-256-GCM ciphertext; the key travels inside the message
```

Private keys, session state, sender-key state and message history exist only
in the browser, in IndexedDB, behind `packages/crypto`.

## 2. The API

Envelopes follow the baseline's `{ data, meta }` shape. Every route requires a
session and membership of `{org}`. Device-scoped routes also require that the
session's account owns `{dev}`.

```
POST   /v1/organizations/{org}/devices                         register: registration id, identity key, signed + kyber + one-time prekeys
GET    /v1/organizations/{org}/devices                         my devices
DELETE /v1/organizations/{org}/devices/{dev}                   revoke
PUT    /v1/organizations/{org}/devices/{dev}/prekeys           replenish one-time keys, rotate the signed key
GET    /v1/organizations/{org}/members/{user}/prekey-bundles   one bundle per active device; consumes a one-time key each

POST   /v1/organizations/{org}/conversations                   direct (one other member) or group (members[])
GET    /v1/organizations/{org}/conversations
PUT    /v1/organizations/{org}/conversations/{cnv}/members     admins add or remove

POST   /v1/organizations/{org}/conversations/{cnv}/messages    { envelopes: [{ deviceId, type, ciphertext }] }
GET    /v1/organizations/{org}/devices/{dev}/socket            WebSocket upgrade, routed to the device's Mailbox object
POST   /v1/organizations/{org}/devices/{dev}/acks              { ids: [env_…] } (also accepted as a socket frame)

POST   /v1/organizations/{org}/devices/links                   UP4: start linking, returns a short-lived code
POST   /v1/organizations/{org}/devices/links/{code}/approve    UP4: an existing device hands over the wrapped identity key

POST   /v1/organizations/{org}/attachments                     UP5: returns an upload URL for a ciphertext blob
GET    /v1/organizations/{org}/attachments/{att}               UP5: members of a conversation that referenced it
```

Rules that carry the security model:

- **Send is all-or-nothing against the device list.** The sender must supply
  one envelope for every active device of every recipient, and for their own
  other devices. A stale list is refused with `409 device_list_mismatch` and
  the current list, so a revoked or newly linked device is never silently
  skipped. This is the same rule Signal's server applies.
- **A one-time prekey is consumed in the statement that reads it.** D1 does it
  in one `UPDATE … RETURNING`; when none are left the bundle falls back to the
  last-resort key.
- **The Mailbox object is the only writer of envelopes.** `messaging-worker`
  authorises, then calls the recipient device's object, which stores the
  envelope and pushes it down the socket if one is open. Sockets use the
  hibernation API so an idle member costs nothing.
- **Rate limits** on bundle fetches (prekey draining) and sends, through the
  baseline's edge limiter.

## 3. The client

Up should feel familiar to anyone who has used WhatsApp: the same layout, the
same gestures, the same places to look. It borrows the conventions and none of
the brand. Up has its own name, mark and accent colour (indigo); it does not
use WhatsApp's green, its doodle wallpaper, its logo or its icon set (UP-J).

Under the surface:

- **`packages/crypto`** — a small Rust crate depending on `libsignal-protocol`
  at a pinned tag, exported with `wasm-bindgen`, loaded in a Web Worker so
  crypto never blocks the page. It implements libsignal's store traits over
  IndexedDB. Private keys are wrapped with a non-extractable WebCrypto key
  before they are written.
- Message history, previews, unread counts and search all come from the
  browser's own store. The server has none of it to give.

### 3.1 Layout

- **Wide screens** — two panes. Left, about a third: the chat list. Right:
  the open conversation, or an empty state with the lock mark and one line
  about encryption. A third pane slides in from the right for contact or
  group info.
- **Phones** — one pane at a time: chat list, then the conversation with a
  back arrow. A round new-chat button sits bottom right of the list. No bottom
  tab bar: Up has chats and settings, and two tabs do not earn a bar.

### 3.2 Chat list

- Header: the member's own avatar (opens settings), the workspace name, a
  new-chat button and an overflow menu.
- A search field under the header, then filter chips: All, Unread, Groups.
- Each row: round avatar, name, last-message preview on one line, time of the
  last message on the right, and under it the unread count in an accent pill.
  A row's own last message shows its ticks before the preview.
- Rows sort by latest activity. Pin and mute arrive in UP6.

### 3.3 Conversation

- Header: avatar, name, and a second line: member count for a group, nothing
  for a direct chat until typing indicators exist (UP6). Tapping the header
  opens the info pane.
- First item in every conversation: a small centred notice, "Messages are
  end-to-end encrypted. Only people in this chat can read them." Tapping it
  opens the safety-number screen.
- Bubbles: the member's own on the right in an accent tint, others on the left
  in a neutral surface, with a small tail on the first bubble of a run. The
  time sits inside the bubble, bottom right, with the ticks beside it.
- Ticks on the member's own messages: one for accepted by the server, two for
  delivered to a recipient device, two in the accent colour for read (UP6).
  Delivery and read receipts are ordinary encrypted messages, so the server
  cannot tell them from text.
- Centred date chips between days ("Today", "Yesterday", then the date).
- In groups, each incoming bubble starts with the sender's name in a colour
  derived from their id, and their avatar sits beside the last bubble of a run.
- Composer: emoji button, attach button (UP5), a text field that grows to five
  lines, and a round send button that appears when there is text. Enter sends
  on wide screens.
- A message menu on long-press or hover: copy and delete-for-me from UP3;
  reply and react from UP6.

### 3.4 Info, safety and devices

- **Contact info** — large avatar, name, email, then an "Encryption" row that
  opens the safety number: libsignal's fingerprint as sixty digits and a QR
  code to scan. An identity-key change puts a notice in the conversation and
  a banner here until the member acknowledges it.
- **Group info** (UP4) — the group's name and picture (both encrypted client
  state), the member list with admin labels, add and remove for admins.
- **Linked devices** (UP4) — under settings: the list of this member's
  devices with last-active times, a "Link a device" button that shows a QR
  code, and sign-out per device.
- **First run** — after sign-in the browser generates an identity, registers
  a device, asks for persistent storage, and says plainly that until a second
  device is linked this browser is the only copy.

### 3.5 Deliberately different from WhatsApp

- No "last seen" and no "online" dot: presence is metadata the server would
  have to hold, and Up's promise is the opposite.
- No Status, Communities or Calls tabs: there is nothing behind them.
- No chat backup switch: there is no backup in this epic (§5).

Delivery rules: strict CSP with no third-party scripts, subresource integrity
on the WebAssembly module, and the build hash shown in settings under About.
A `/lab/crypto` page exists in UP1 only, to prove the WebAssembly build
before any server exists; UP3 removes it.

## 4. Events, secrets, and integrations

- Audit events: `device.registered`, `device.revoked`, `device.linked`,
  `conversation.created`, `conversation.member_added|removed`. Never a message.
- Secrets: VAPID key pair for Web Push (UP5), generated at bootstrap.
- Cloudflare: Durable Objects on the `messaging-worker` (needs Workers Paid),
  D1 through the baseline's database, an R2 bucket in UP5 (needs an R2-scoped
  token, see UP-G).
- No SMS provider, no payment provider, no third-party analytics.

## 5. Out of scope

- Talking to real Signal users, or any federation.
- Phone-number registration and contact discovery.
- Voice and video calls.
- Native iOS, Android and desktop apps.
- Sealed sender and zero-knowledge groups: the server knows who is in a
  conversation and who sent an envelope to whom (UP-F).
- History on a newly linked device, and cloud backup of messages.
- Presence ("online", "last seen"), status updates, communities, broadcast
  lists.
- Disappearing messages, edits, delete-for-everyone, stickers, polls.
- Server-side search and content moderation, which the design makes impossible.
