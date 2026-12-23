# up-actions: design

What each action sends, what a device does when it arrives, what is stored,
what the screens are, and what the server learns. Written with AC-1; each
later task sharpens its own section in its own pull request and records every
departure in `IMPLEMENTATION-STATUS.md`.

## 1. The rules every action follows

1. **Everything travels inside the ciphertext.** An action is a plaintext
   envelope of `lib/up/wire.ts` (`{ v: 1, kind, id, conversationId, sentAt, … }`),
   encrypted per device (pairwise in a direct chat, sender key in a group) and
   sent through the same `POST …/messages` as a text. The server sees a
   ciphertext of a padded length and who it is for, exactly as today.
2. **Two ways to add something, chosen by what an older client should show.**
   - *A new kind* (`edit`, `delete`, `poll-vote`, `star`, `resend-request`): a
     client that does not know it acks it and shows nothing. Right for
     something that changes another message.
   - *An optional field on `text`* (`forwarded`, `mentions`, `poll`,
     `location`, `contact`): a client that does not know the field shows the
     `body`, which the sender fills with a readable fallback. Right for
     something that is itself a message. This is how attachments already
     work (`body` is the caption or "📷 Photo").
3. **The sender's other devices are recipients like any other.** A send goes
   to every device in the conversation's list, the sender's own included, so
   an action made on a phone shows on the same member's laptop without a
   second mechanism.
4. **Who may do what is checked by every receiving client**, against the
   envelope's `senderUserId` (which the server sets from the session and the
   device, not from the plaintext). The server cannot check: it cannot read
   the action. An action that fails the check is acked and changes nothing.
5. **Time is the server's where it decides something.** Windows (24 hours to
   edit, 48 to delete) are measured between the two envelopes' `receivedAt`,
   not the sender's clock. The sending client applies the same window to its
   own menu with its own clock, so the option disappears when it would be
   refused.
6. **Idempotent and order-tolerant.** An envelope redelivered is dropped by
   its id as today. A payload sent again under new envelopes (a retry after a
   502) or arriving after a newer one changes nothing. An action whose target
   is not on the device is ignored: actions are not queued for messages that
   may never come.
7. **Notices are data.** "This message was deleted", "Forwarded", "edited"
   are fields on the stored message (`deletedBy`, `forwarded`, `editedAt`)
   and are worded when drawn, so the `up-reach` lane can translate them. No
   new English sentence is stored.
8. **Where the code is.** Each action's logic is in
   `apps/web-console-next/src/lib/up/actions/` and its screens in
   `src/components/up/actions/`. The shared files call in at fixed points:
   - `wire.ts` asks `actions/wire.ts#decodeAction` before calling a kind unknown;
   - `messenger.ts` exposes `messenger.actions` (an `ActionHost`: the store,
     the serial queue, emit, pump) and, on receive, hands any action payload
     to `actions/receive.ts`; action kinds send in the text lane, so they stay
     in order with the messages they change;
   - `conversation.tsx`'s bubble calls `useMessageActions(message, conversationId)`
     (`components/up/actions/message-actions.tsx`) and places its three
     parts: extra menu items, dialogs, and marks beside the time.

## 2. Wire kinds

| Kind / field | Task | Shape (beyond the base fields) | An older client shows |
|---|---|---|---|
| `edit` | AC-1 | `targetId`, `body` | the original text, unmarked |
| `delete` | AC-2 | `targetId` | the original message, still there |
| `text.forwarded` | AC-3 | `true` | the message, without the "Forwarded" mark |
| `star` | AC-4 | `targetId`, `conversationId` of the target, `starred: boolean`; sent only in the note-to-self conversation | nothing (it is the member's own older device: its stars are not synced) |
| `text.mentions` | AC-6 | `string[]` of member ids; the body carries `@name` as typed | the text with the names as plain text, no highlight, no mention notification |
| `text.poll` | AC-7 | `{ question, options: string[2..12], multiple: boolean }` | the body: "📊 question" and the options as lines |
| `poll-vote` | AC-7 | `pollId`, `options: number[]` (the voter's whole current choice; empty withdraws) | nothing; its own poll bubble is plain text |
| `text.location` | AC-8 | `{ latitude, longitude, accuracyMeters?, label? }` | the body: "📍 label" and a line with the coordinates |
| `text.contact` | AC-8 | `{ userId, name }` (name as the sender saw it, for a client that cannot look the member up) | the body: "👤 name" |
| `resend-request` | AC-9 | `receivedAt` of the envelope that would not open, `senderDeviceNumber` it came from | nothing; the placeholder stays, as today |

No new server route, table or column is expected for AC-1 to AC-3, AC-5 and
AC-7 to AC-9. The two exceptions are named in §8.

## 3. AC-1: edit a sent message

- **Who and when.** The sender; a text message without an attachment (a
  caption is not editable in this version); within 24 hours.
- **Send.** `{ kind: "edit", targetId, body }`, the whole new text, trimmed,
  1 to 16 000 code units. The sender's store is changed in the same
  transaction that queues the payload. Editing to the same text sends
  nothing. A message that failed to send is simply corrected locally, with no
  `edit` and no mark: "Try again" sends the corrected text.
- **Apply** (every device, the sender's others included) only if: the target
  is on the device, in this conversation, a text without attachment; the
  envelope's sender is the target's sender; the edit's `receivedAt` is within
  24 hours (plus five minutes for an edit made at the last minute) of the
  target's; and the edit's `sentAt` is later than the `editedAt` already
  stored. The last rule makes a repeat or an out-of-order older edit a no-op:
  edits of one message all come from one member, so their own clock orders them.
- **Store.** `StoredMessage.editedAt` (the edit's `sentAt`). The body is
  replaced; earlier versions are not kept anywhere. An optional field: older
  stored histories need no migration.
- **What follows the text.** The chat list's preview, when the edited message
  is the conversation's last. Search, because it reads bodies. Replies that
  quote it: each stores an excerpt of what it quoted, so the edit rewrites
  the excerpt in the replies after it, in the same transaction.
- **Does not change.** The message's place in the thread, its ticks, the
  unread count, its disappearing timer. An edit does not notify.
- **Screens.** Bubble menu → "Edit" (own text messages inside the window) → a
  dialog with the text; Save is off while the text is empty or unchanged;
  ⌘/Ctrl+Enter saves. The bubble shows "edited" before the time.
- **Limits, on purpose.** A recipient who was offline past the window never
  sees the edit (their copy stays as first sent, while the sender's shows
  "edited"). An edit the server refuses for good (the member left the group
  between) stays local. Both are recorded in the status file.

## 4. AC-2: delete for everyone

- **Who and when.** The sender within 48 hours of sending; in a group, any
  admin, any message, any time (roles as `ConversationRecord.memberRoles`
  holds them, which the server sets).
- **Send / apply.** `{ kind: "delete", targetId }`. Applied if the envelope's
  sender is the target's sender and inside the window, or is an admin of the
  group. The stored message keeps its id, place and sender and loses its
  body, attachment, reactions and reply quote; it gains
  `deletedBy: userId` and `deletedAt`. The bubble draws "This message was
  deleted" (or "You deleted this message", or "Deleted by an admin") from
  those fields. Replies that quoted it lose their excerpt and are marked so
  the quote draws "Deleted message". The chat list's `last` carries the same
  marker instead of a stored sentence.
- **The attachment** is deleted from the server by its uploader's device, the
  way an expired one is (`DELETE …/attachments/{id}`, retried on the sweep).
  When an admin deletes someone else's photo, the uploader's device deletes
  the blob when the `delete` reaches it.
- **Not sent yet.** Deleting a message that is still in the outbox removes
  the outbox entry in the same transaction and sends nothing. (HD-10 owns
  the same fix for "delete for me"; whichever lands second builds on the
  first.)
- **Limits.** An old client keeps showing the message. A device offline for
  more than the mailbox's 30 days never gets the delete.

## 5. AC-3 to AC-9, in brief (each task completes its section)

- **AC-3 forward, select.** Selection is a mode of the thread (long-press or
  the menu's "Select"): a bar with Forward, Copy, Delete for me. Forward
  opens a chat picker (one or more chats) and sends each message as a new
  `text` with `forwarded: true`, the same body, and the same `attachment`
  reference (id, key, digest): no second upload. The original sender is not
  named. Consequence for retention: a forwarded attachment's blob must
  outlive the first message, so deleting for everyone (AC-2) or expiry does
  not delete a blob the same device has forwarded; the store keeps a count.
- **AC-4 star.** Stars are local data (`StoredMessage.starred`), synced to
  the member's other devices by a `star` payload in a **note-to-self
  conversation** (a direct conversation whose only member is oneself), so
  the other side of the starred chat receives nothing. See §8 for the one
  server change. Lists: Settings → Starred, and each chat's info.
- **AC-5 message info.** `StoredMessage.receipts: { [userId]: { deliveredAt?, readAt? } }`
  replaces "the first receipt sets the status" in groups: `status` becomes
  derived (two ticks when every current member has it; coloured when every
  member whose read receipts arrive has read it). The store gets a record
  version step: a message stored before has no `receipts`, opens as it is and
  shows its old status, with per-member rows reading "unknown".
- **AC-6 mentions.** See §7.
- **AC-7 polls.** A poll is a `text` with `poll`. A vote is `poll-vote` with
  the voter's whole choice; each device keeps the latest vote per member (by
  the vote envelope's `receivedAt`, so a late or repeated one cannot double
  count) on the poll's stored message and tallies locally.
- **AC-8 location, contact.** `text` with `location` or `contact`. The
  location card opens `geo:`/the platform's maps link; no tiles are fetched.
  `Permissions-Policy` changes from `geolocation=()` to `geolocation=(self)`;
  the native apps declare when-in-use location with the sentence the picker
  shows.
- **AC-9 ask again.** The placeholder offers "Ask to send again", which
  sends `resend-request` to the sender's devices. A device that still has a
  message it sent in that conversation at that server time (`sentAt` of the
  send's answer, kept on its own messages from AC-9 on) sends it again as an
  ordinary send, after resetting the session or sender key with the asking
  device; the receiver drops the placeholder when the message arrives. One
  request per placeholder, and at most a few per chat per hour, counted on
  both sides.

## 6. The message store

| Field | Task | Needs a version step |
|---|---|---|
| `StoredMessage.editedAt` | AC-1 | no (optional) |
| `StoredMessage.deletedBy`, `deletedAt`; `replyTo` marked deleted; `LastMessage` marker | AC-2 | no |
| `StoredMessage.forwarded` | AC-3 | no |
| `StoredMessage.starred` | AC-4 | no |
| `StoredMessage.receipts` | AC-5 | **yes**: `status` changes meaning in groups |
| `StoredMessage.mentions`; `ConversationRecord.mentioned` | AC-6 | no |
| `StoredMessage.poll`, votes | AC-7 | no |
| `StoredMessage.location`, `contact` | AC-8 | no |
| own messages' `serverAt` | AC-9 | no |

Backups (`lib/up/backup/history.ts`) carry stored messages whole, so these
fields travel in a backup without a format change; each task checks that with
a test when its field lands.

## 7. Mentions and mute (agreed names, for `up-flow` FL-2)

- **In the encrypted message:** `mentions: string[]` on the `text` payload:
  the member ids mentioned, in order of first mention. A client decides
  "this mentions me" with `payload.mentions.includes(selfId)`; that is the
  flag a muted chat still notifies on. Stored as `StoredMessage.mentions`,
  and `ConversationRecord.mentioned = true` until the chat is read (the @
  mark on the chat row).
- **On the send request**, only if mute is ever enforced by the server (today
  mute is local to the device, and the server pushes regardless):
  `mentionedUserIds?: string[]` on `SendMessageRequest`. It tells the server
  that a message concerns those members, nothing about what it says. AC-6
  adds the field to `packages/contracts` and sends it; the server ignores it
  until FL-2 gives it a use.

## 8. What the server learns

Nothing new from AC-1, AC-2, AC-3, AC-5, AC-7, AC-8 and AC-9: every one is an
ordinary encrypted send, indistinguishable from a text except by padded
length (an `edit` is as long as a message; a `delete` or a vote is short, as a
reaction or receipt already is).

Two things do reach the server, both metadata, both stated in the privacy
page's list when they land:

- **AC-4:** that a member has a conversation with only themselves and sends
  to it (the server must allow a direct conversation with oneself). It
  cannot tell a star from any other note.
- **AC-6:** `mentionedUserIds` on a send, if and when FL-2 needs the server
  to let a mention through a mute it enforces.

Deleting for everyone removes an attachment's ciphertext from the server
sooner than it would have gone; that is less data, not more.

## 9. Tests

Each task brings unit tests beside `tests/web-console-next/src/up/`
(`actions-<name>.test.ts`: the real `Messenger`, `MessageStore` and socket
over the in-process fake server) and one Playwright spec
(`tests/web-console-next/e2e/actions-<name>.spec.ts`: two or three browser
contexts with the real WebAssembly crypto), sharing `e2e/actions-helpers.ts`.
Every spec ends by checking that no message text is readable in anything the
fake server was sent. `tests/messaging-worker/src/no-plaintext.test.ts` is
untouched by tasks that change no server code and must keep passing.
