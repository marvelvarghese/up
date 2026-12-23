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
| `star` | AC-4 | `targetId`, `starred: boolean`; sent to the member's own other devices only (`ownDevicesOnly`) | nothing (it is the member's own older device: its stars are not synced) |
| `text.mentions` | AC-6 | `string[]` of member ids; the body carries `@name` as typed | the text with the names as plain text, no highlight, no mention notification |
| `text.poll` | AC-7 | `{ question, options: string[2..12], multiple: boolean }` | the body: "📊 question" and the options as lines |
| `poll-vote` | AC-7 | `pollId`, `options: number[]` (the voter's whole current choice; empty withdraws) | nothing; its own poll bubble is plain text |
| `text.location` | AC-8 | `{ latitude, longitude, accuracyMeters?, label? }` | the body: "📍 label" and a line with the coordinates |
| `text.contact` | AC-8 | `{ userId, name }` (name as the sender saw it, for a client that cannot look the member up) | the body: "👤 name" |
| `resend-request` | AC-9 | `to` (the member whose message would not open), `at` (the server's time for that envelope) | nothing; the placeholder stays, as today |
| `text.resentFor` | AC-9 | the server's time (ISO 8601) of the envelope this message is sent again for | the message, as a new one at the end; its placeholder stays |
| `resend-skip` | AC-9 | nothing | nothing |

No new server route, table or column is expected. The one mark the server
is sent (AC-6, defined by FL-2) is named in §8.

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
  holds them, which the server sets). Only messages that say something
  (`kind: "text"`, with or without an attachment), not notices.
- **Send / apply.** `{ kind: "delete", targetId }`. A device applies it if the
  message is there and not already deleted, and the envelope's sender is the
  message's sender with the delete's `receivedAt` within 48 hours (plus five
  minutes) of the message's, or is a member the device holds as an admin of
  the group. A plain member's delete of someone else's message is acked and
  ignored by every client.
- **What is left.** The stored message keeps its id, place, sender and time
  and loses its body, attachment (key included), reactions, its own reply
  quote and its "edited" mark; it gains `deletedBy` and `deletedAt`. It takes
  no reaction, edit or second delete afterwards.
- **Worded when drawn** from `deletedBy`: "You deleted this message", "This
  message was deleted", or "This message was deleted by an admin". Replies
  that quoted it lose their excerpt and get `quoteDeleted`; the quote draws
  "Deleted message". The chat list's `last` gets `deleted: true` with an
  empty preview and draws "This message was deleted" (the list does not know
  who deleted it). No sentence is stored.
- **The attachment** is deleted from the server by a device of the member who
  uploaded it, the way an expired one is (`DELETE …/attachments/{id}`, a 404
  counting as done): at once when the uploader deletes, and when the `delete`
  reaches the uploader's device if an admin did. Like the expiry sweep, the
  retry list lives in memory: a delete that fails and is not retried before
  the tab closes leaves the ciphertext until the server's own retention
  removes it.
- **Not sent yet.** A message of one's own that the server has not been asked
  to take (still waiting in the outbox untried, or refused for good) is not
  announced as deleted: its outbox entry and the message are removed in one
  transaction and nothing is sent. A send that was tried and whose answer is
  unknown is cancelled too, and a `delete` follows it, so a copy that did
  land is taken back. For this the outbox no longer writes back an entry
  that was removed while it was being prepared or sent
  (`Messenger.keepQueued`); HD-10's "delete for me cancels the send" builds
  on the same guard.
- **Screens.** Bubble menu → "Delete for everyone" (after "Delete for me") →
  a confirmation. A deleted bubble's menu has only "Delete for me".
- **Limits.** An old client keeps showing the message. A device offline for
  more than the mailbox's 30 days never gets the delete. A device whose copy
  of the group's roles is stale (someone was just made admin) ignores that
  admin's delete until it has synced; the delete is not replayed.

## 5. AC-3 to AC-9, in brief (each task completes its section)

- **AC-3 forward, select.** See §5a.
- **AC-4 star.** See §5b.
- **AC-5 message info.** See §5c.
- **AC-6 mentions.** See §7.
- **AC-7 polls.** See §5d.
- **AC-8 location, contact.** See §5e.
- **AC-9 ask again.** See §5f.

## 5a. AC-3: forward, and select several messages

- **A forward is a new ordinary message** in the chat it goes to: a `text`
  with `forwarded: true`, the original's body and, for a photo, file or voice
  note, the original's `attachment` reference unchanged (id, key, digest,
  preview). The recipients fetch the ciphertext that is already on the
  server; nothing is uploaded again. (The server lets any active member of
  the workspace fetch an attachment by id; the id and key only ever travel
  inside encrypted messages.)
- **What a forward leaves behind:** the original sender's name, its reply
  quote, its reactions, its "edited" mark. The new chat's disappearing timer
  applies to it. Deleted messages, undecryptable ones and notices cannot be
  forwarded.
- **`TextExtras`.** `forwarded` is the first of the optional fields the
  actions add to `text` (`lib/up/actions/wire.ts`): one interface that both
  `TextPayload` and `StoredMessage` extend, one decoder `wire.ts` calls, and
  `pickTextExtras` where the messenger copies them between the wire and the
  store (send, receive, "Try again"). Later fields (`mentions`, `poll`,
  `location`, `contact`) are added there without touching the shared files.
- **The file's lifetime.** A forwarded attachment depends on the first
  upload. On the uploader's own device, deleting a message for everyone
  leaves the file on the server while another stored message (a forward)
  still points at it. A forward made by someone else is not known to the
  uploader's device: if the uploader deletes the original for everyone, or
  its disappearing timer runs out, a forwarded copy that was not yet
  downloaded can no longer be opened. Recorded as a limit.
- **Selection** is a mode of the thread (`components/up/actions/selection.tsx`):
  the bubble menu's "Select" enters it with that message (on a phone the
  long-press opens the same menu); a tap on a row toggles it and nothing
  else reacts to the tap; a bar shows the count and Copy, Forward, Delete
  for me, and Cancel. It ends when the action is done, when cancelled, when
  the last selected message goes away, or when another chat is opened.
- **Copy** puts one message's text on the clipboard as it is; several as a
  line each, "[date, time] Name: text", oldest first.
- **Forward** opens a picker of chats (existing chats first, then people with
  no chat yet, whose direct chat is opened on send), with search and any
  number of targets. Messages go oldest first to each.
- **Delete for me** asks once and removes them from this device.

## 5b. AC-4: starred messages

- **A star is the member's own mark**: `StoredMessage.starredAt` in this
  device's encrypted store. The other people in the chat are sent nothing
  about it and cannot learn of it.
- **Between the member's own devices** a star travels as
  `{ kind: "star", targetId, starred }` in the message's conversation,
  encrypted for the member's other devices alone. The send is marked
  `ownDevicesOnly`, the mechanism `up-flow` FL-1 added for its notes about a
  chat: the server accepts envelopes for the caller's own other devices
  only, and wakes nobody for it. With no other device nothing is sent.
- **Apply** only if the envelope comes from the member themselves and the
  message is on the device, in that conversation. A `star` from anyone else
  is acked and ignored. Star and unstar apply in the order they arrive.
- **Best effort.** The mark is stored first; the note waits in the outbox
  like any send and is dropped after a few refused tries, as FL-1's notes
  are. A device linked later does not get earlier stars this way; a backup
  or a transfer carries them, because they are part of the stored messages.
- **Lists.** Settings → "Starred messages" (every chat, newest first, with
  who said it and where), and a "Starred messages" block in each chat's info.
  They are read by walking the device's stored messages; there is no index.
- **Open at the message.** A row opens the chat and the thread scrolls to
  the message and marks it, loading older pages until it is there
  (`components/up/actions/open-at.ts`: `openChatAt(conversationId, messageId)`
  and the thread's `useOpenAtMessage`). The request is held in memory, not in
  the address. Any other list that needs to open a chat at a message
  (search, in `up-flow`) can call the same function.
- **Deleting for everyone** removes the star with the rest of the message.
- **What the server learns:** that a member sent something to their own
  other devices in a chat, which it already learns from FL-1's notes. It
  cannot tell a star from any of those.

## 5c. AC-5: who has it and who has read it

- **A line per recipient.** An own message keeps
  `receipts: { [userId]: { deliveredAt?, readAt?, readsOff? } }`, started
  when it is sent with a line for every other member of the chat. A receipt
  fills in the line of the member it comes from, with the server's time for
  that receipt's envelope; the first time is the one kept. A recipient is a
  member, not a device: the first of their devices to report counts.
- **The ticks are worked out from the lines** (`actions/receipts.ts`), over
  the recipients who are still in the chat: one tick until every one of them
  has it, two when they all do, coloured when every one who sends read
  receipts has read it. Someone who leaves stops being waited for; someone
  who joins later was never sent the message and has no line. In a direct
  chat there is one line and the ticks mean what they always did. Ticks
  still only move forward.
- **Read receipts off.** A member who has turned them off sends
  `reads: false` on their delivered receipt, so the colour does not wait for
  a read that will never be reported; if every recipient has them off the
  ticks stay grey. This tells the sender (inside the encryption, not the
  server) that the member has read receipts off, which Message info shows as
  "Read receipts off". As before, a member whose own read receipts are off
  ignores the read receipts of others, and Message info then shows no read
  column at all.
- **The stored format.** An own message written from AC-5 on carries
  `format: 2`: its lines are complete and are counted. A message stored
  before has no `format`: it opens as it is, keeps its status, and follows
  the old rule (a receipt moves it forward); receipts that arrive from now
  on are recorded on it per person, but are not taken for the whole list.
  Nothing is rewritten when the store opens, and the record encryption (its
  key and additional data) is unchanged.
- **Message info**: "Info" in the menu of one's own messages. A row per
  recipient: "Delivered <time>" or "Not delivered yet"; "Read <time>", "Not
  read yet" or "Read receipts off"; "left the group" where it applies. For
  an old-format message it says that only what has been reported since is
  shown. It updates while open.

## 5d. AC-7: polls

- **A poll is a message**: a `text` with
  `poll: { question, options: string[2..12], multiple }`. Its body is the
  same in plain text ("📊 question" and a line per option), which is what a
  client that does not know polls shows and what the chat list previews.
  A question is 1 to 300 characters; an option 1 to 100, each different
  (ignoring case and surrounding spaces).
- **A vote is its own encrypted message**, `{ kind: "poll-vote", pollId, options }`,
  sent to everyone in the chat: the voter's WHOLE current choice as indexes
  into the poll's options. Changing a vote is sending a new one; an empty
  choice withdraws it.
- **Each device tallies what it has received.** On the poll's stored message
  it keeps `pollVotes: { [userId]: { options, at } }`, one line per voter,
  where `at` is the vote's `sentAt` (the voter's own clock). A vote replaces
  the voter's line only when it is newer than the line there, so a vote that
  arrives twice, or late after a newer one, changes nothing, and nobody is
  counted twice. A vote that does not fit the poll (an option it does not
  have, two answers where one is allowed) or names a message that is not a
  poll is acked and ignored. There is no server tally, and polls do not
  close.
- **What a vote does not do:** make a bubble, move the chat in the list, or
  raise the unread count.
- **Screens.** The composer's paperclip opens a short attach menu: "Photo or
  file" (the picker it always opened) and "Poll". The poll dialog takes a
  question, 2 to 12 options and "Allow several answers". In the bubble each
  option is a button with its count and a bar; pressing one votes (or, if it
  is already yours, takes it back); a line says how many people voted.
- **With the other actions.** A poll cannot be edited or forwarded (its
  votes would not follow it). Deleting it for everyone removes the poll and
  its votes. It can be starred, replied to and reacted to like any message.
- **Where only admins send (GR-2).** A poll is a post: only an admin can
  send one, and anyone else's is dropped. A vote is an answer, as a
  reaction is: every member can vote on an admin's poll. The group
  settings say so ("Everyone can still react and vote in polls").
- **Limits.** Two devices of one voter with clocks far apart can order that
  voter's own votes wrongly. Someone who joins the group later has the poll
  only if it was sent after they joined, and sees only the votes sent since.

## 5e. AC-8: share a location or a contact

- **Both are messages**: a `text` with `location: { latitude, longitude, accuracyMeters?, label? }`
  or `contact: { userId, name }`. The body says the same in plain text
  ("📍 label (lat, lon)", "👤 name") for a client that does not know the
  field and for the chat list.
- **A location is one point, read once.** The attach menu's "Location" opens
  a dialog that says what will happen; nothing is read until the member
  presses "Use my location". The device's own permission prompt follows.
  The point is shown (to five decimal places, with how sure the device was)
  before it is sent; the member may name the place. What is sent is rounded
  to five places (about a metre) and the accuracy to a whole metre. Nothing
  is read again afterwards: there is no live location.
- **No map is fetched.** The card shows the name, the coordinates and the
  accuracy, "Open in Maps" (Apple Maps' own link on Apple devices, the
  `geo:` scheme everywhere else, which the device hands to its maps app)
  and "Copy coordinates" for a device with nothing registered for `geo:`.
  Up does not load tiles or call a geocoder; the point leaves the app only
  when the member presses the link.
- **A contact** is a member of the workspace chosen from a list. The card
  shows their name as it is now (the sent name if they are no longer in the
  workspace) and "View profile", which opens their contact info.
- **Who may ask where the device is.** `Permissions-Policy` goes from
  `geolocation=()` to `geolocation=(self)`: this origin, no frame, no other
  origin. Android declares `ACCESS_COARSE_LOCATION` and
  `ACCESS_FINE_LOCATION` (the second was already declared for Android 11
  and older, where the mesh's Bluetooth scan needs it; it now applies to
  every version) and no background location. iOS declares
  `NSLocationWhenInUseUsageDescription`: "Up reads your location only when
  you choose to send it in a chat. It is sent once, end-to-end encrypted,
  and Up does not track you." Neither platform declares "always".
- **With the other actions.** Neither can be edited. Forwarded, each stays
  what it is (the field is carried). Deleting for everyone removes the
  point or the card with the rest of the message.

## 5f. AC-9: ask for a message again

- **What the asking device knows** about a message that would not open is
  who sent it and the server's time for its envelope (the placeholder's
  `sortAt`). "Ask to send again" sends `resend-request { to, at }` in the
  chat as an ordinary encrypted send, and marks the placeholder ("Asked to
  send again"): one request per placeholder.
- **What the sender's device knows.** From AC-9 on, an own message keeps
  the server's time for the send that carried it (`serverAt`, from the
  send's answer; every envelope of one send has that time). A device
  answers a request addressed to its member when it still has a text it
  sent in that chat with that `serverAt` (a copy that came from another of
  the member's devices is matched by its arrival time; a message from
  before AC-9 by its own clock within a minute). A message deleted for
  everyone, or for the sender, is not there to send.
- **The answer** is the original payload (same id, same body, attachment,
  quote and extras; what is left of a disappearing timer) with
  `resentFor: at`. Before it is encrypted the sender's device takes a new
  prekey bundle for the asking device and starts a fresh session with it,
  replacing the one that failed.
- **Only the asking device gets it.** A send must name every device in the
  chat. The asking device's envelope carries the message, encrypted
  pairwise in the fresh session (in a group too: not under the sender
  key). Every other device's envelope carries `resend-skip`, which says
  nothing. In a group the asking device is also taken off the list of
  devices holding the sender key, so the next group message brings the key
  to it again.
- **Who may ask.** In a direct chat, the other member (or one's own other
  device). In a group, only a member the message was sent to: the
  recipients were recorded with the message when it was sent (AC-5's
  `receipts`, `format: 2`). So nobody who joined later can pull an older
  message out of a member's device, and a group message from before AC-5
  is not answered.
- **The receiving device** puts the message where the placeholder stood
  (same place in the thread, no second unread count, the placeholder
  removed), sends its delivered receipt as for any message, and the
  sender's ticks move.
- **Limits.** Five requests per chat per hour from one device, and a
  device answers five per chat per member per hour; at most three messages
  per request. Both counts live in the page's memory: a reload forgets
  them, which the other side's count covers.
- **Where only admins send (GR-2).** The answer is a `text`, and every
  device drops a `text` from a member who may not post. So a message a
  member sent before the group was closed to them cannot be asked for
  again afterwards: their device does not answer, and the placeholder
  stays. An admin's messages are asked for and answered as anywhere.
- **What it does not do.** It does not repair the asking device's own
  outgoing session (its next message starts or continues its own); it
  cannot bring back a message every sending device has lost; an edit made
  since is sent as the current text without the "edited" mark.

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

## 7. AC-6: mentions, and what mute must let through (for `up-flow` FL-2)

- **In the encrypted message**, on the `text` payload:
  - `mentions: string[]`: the mentioned members' ids, each once, in order of
    first mention. **"This message mentions me" is
    `mentions.includes(selfId)`** (`mentionsUser` in
    `lib/up/actions/mentions.ts`): the flag a muted chat still notifies on.
  - `mentionSpans: [index, start, length][]`: where each "@Name" sits in the
    body (UTF-16 code units; `index` points into `mentions`). The body keeps
    "@Name" as typed, so a client that does not know mentions shows readable
    text; one that does draws each span with the member's name as it is now.
- **Stored** as the same two fields on the message, and
  `ConversationRecord.mentioned = true` from the moment a message that
  mentions this member arrives unseen until the chat is read: the chat row's
  @ mark. Mute does not affect it. It is not set when the chat is open as
  the message arrives, nor by one's own messages.
- **On the send request:** the envelopes addressed to a mentioned member's
  devices carry `mention: true`, the per-envelope mark `up-flow` FL-2
  defined (`OutgoingEnvelope.mention`). FL-2's server leaves out the wake-up
  for members who have muted the chat, unless their envelope is so marked.
  An earlier draft of this design put the ids on the request as
  `mentionedUserIds`; FL-2 landed first with the narrower per-envelope
  mark, and AC-6 uses that. Nothing else about a mention is sent.
- **The composer**: in a group, "@" at the start of a word opens a list of
  the other members; typing narrows it; Enter, Tab or a press chooses and
  writes "@Name "; Escape closes it. What is sent is worked out from the
  text when it is sent (`findMentions`): the longest matching name wins, a
  name must end at a word boundary, and a name typed out by hand mentions
  just the same. Direct chats have no picker and send no mentions. A photo's
  caption does not mention.
- **Edits and forwards.** An edit replaces the text, so the edited message
  drops its mention fields and shows names as plain text; the notification
  it caused already happened. A forward does not carry mentions.
- **Limits.** Two members with exactly the same display name cannot be told
  apart by typing; the first in the group's member list is mentioned.

## 8. What the server learns

Nothing new from AC-1 to AC-5 and AC-7 to AC-9: every one is an
ordinary encrypted send, indistinguishable from a text except by padded
length (an `edit` is as long as a message; a `delete` or a vote is short, as a
reaction or receipt already is).

One thing does reach the server, and it is metadata:

- **AC-4:** nothing new. A star is an own-devices-only send, which the
  server already sees for `up-flow`'s chat notes and cannot tell from them.
- **AC-6:** which devices' envelopes a message marks as a mention (FL-2's
  `mention: true`): that a message concerns those members, and nothing of
  what it says. The server uses it to wake a muted member and keeps nothing
  from it.

Deleting for everyone removes an attachment's ciphertext from the server
sooner than it would have gone; that is less data, not more.

AC-9 adds two ordinary sends (the request, the answer) and one fetch of a
prekey bundle, which a first message to a device already makes. The server
can see that a send in one direction was followed by a bundle fetch and a
send in the other, as it can for any exchange; it is told nothing of which
message was asked for. The answer's envelopes differ in padded length
(the asking device's is as long as the message, the others' the shortest
size), so the server can tell which device the answer was for; it could
already tell which device had just sent a request.

## 9. Tests

Each task brings unit tests beside `tests/web-console-next/src/up/`
(`actions-<name>.test.ts`: the real `Messenger`, `MessageStore` and socket
over the in-process fake server) and one Playwright spec
(`tests/web-console-next/e2e/actions-<name>.spec.ts`: two or three browser
contexts with the real WebAssembly crypto), sharing `e2e/actions-helpers.ts`.
Every spec ends by checking that no message text is readable in anything the
fake server was sent. `tests/messaging-worker/src/no-plaintext.test.ts` is
untouched by tasks that change no server code and must keep passing.
