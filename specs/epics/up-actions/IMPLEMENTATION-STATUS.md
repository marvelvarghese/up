# up-actions (AC): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| AC-1: Edit a sent message | Merged | #73 |
| AC-2: Delete for everyone | Merged | #77 |
| AC-3: Forward, and select several messages | Merged | #83 |
| AC-4: Starred messages | Merged | #88 |
| AC-5: Message info: who has it and who has read it | Merged | #96 |
| AC-6: Mentions in groups | Merged | #99 |
| AC-7: Polls | Merged | #102 |
| AC-8: Share a location or a contact | Merged | #105 |
| AC-9: Ask for a message again | Built; in review | this pull request |

## AC-1: edit a sent message

**What shipped.** A new encrypted wire kind, `edit` (`targetId`, `body`). The
sender's bubble menu has "Edit" on their own text messages for 24 hours; a
dialog takes the new text; every device that gets the edit replaces the text
and the bubble says "edited". The chat list's preview, search, and the quote
in replies to the message follow the edit. No server code, route, table or
migration changed: the server sees one more ordinary encrypted send.

**Where the code is.**

- `apps/web-console-next/src/lib/up/actions/`: `wire.ts` (the kind and its
  decoder), `edit.ts` (the rules: who, when, what follows), `host.ts` (the
  `ActionHost` the messenger hands to actions), `receive.ts` (dispatch).
- `apps/web-console-next/src/components/up/actions/`: `message-actions.tsx`
  (`useMessageActions`: the bubble's extra menu items, dialogs and marks),
  `edit-message.tsx` (the dialog).
- Shared files, touched only to call in: `wire.ts` (the union, and
  `decodeAction` before "unknown"), `messenger.ts` (`get actions()`, the
  receive branch, the text lane), `message-store.ts`
  (`StoredMessage.editedAt`), `conversation.tsx` (the bubble places the
  hook's three parts).
- `specs/epics/up-actions/design.md`: written here, for the whole epic.

**Departures from the README and the design.**

- "Within 24 hours" is measured by receiving devices between the two
  envelopes' server times, with five minutes of grace for an edit made at
  the last minute. A recipient who gets the edit later than that (the sender
  was offline, or the send was retried for a long time) keeps the original
  text while the sender's own bubble says "edited". The contract asks for
  exactly this ("an edit that arrives late … changes nothing"); it is written
  here because the two sides can then disagree.
- A caption on a photo or file cannot be edited (the README says "text
  only"; this reads it as "messages that are only text").
- A message that failed to send is corrected in place with no `edit` payload
  and no "edited" mark: "Try again" sends the corrected text.
- Repeats and ordering use the sender's own clock (`sentAt` of the edit
  against the stored `editedAt`), not an edit id: all edits of one message
  come from one member, and this also stops an older edit landing over a
  newer one.
- The edit screen is a dialog, not the composer, so the composer (which the
  media lane is changing) is untouched.

**Tests.** `tests/web-console-next/src/up/actions-edit.test.ts` (12 tests:
the wire kind; recipient and the sender's second device; reply quotes and
preview; a group; an edit from someone else; a late edit; a repeated and an
out-of-order edit; unchanged text; a failed message; a missing target).
`tests/web-console-next/e2e/actions-edit.spec.ts` (two browsers with the real
crypto module: edit, preview, reply quote, reload, no plaintext in anything
the server was sent). `tests/messaging-worker` (no-plaintext among them)
unchanged and passing.

**Not verified.**

- On a real phone (the long-press menu, the dialog above the keyboard).
- Against the deployed stage app with two signed-in accounts: this session
  does not sign in. The live check after the merge is limited to the app
  being served and the run on `main` being green; it is recorded with AC-2.
- An older client receiving an `edit`: covered by the unit test that an
  unknown kind decodes as `unknown` (which the messenger acks and ignores),
  not by running an old build.
- `orun validate` and `orun plan`: the CLI is not installed in these
  sessions.

## AC-2: delete for everyone

**What shipped.** A new encrypted wire kind, `delete` (`targetId`). "Delete
for everyone" in the bubble menu: the sender for 48 hours, a group's admins
for any message at any time. Every device that applies it keeps the bubble's
place and sender and shows "This message was deleted" (or "You deleted this
message", or "…by an admin"), worded when drawn from stored data. The text,
the attachment and its key, the reactions and the quote in replies are
removed; the chat list says the last message was deleted; the uploader's
device deletes the attachment's ciphertext from the server. Deleting a
message that has not been sent cancels the send. No server code, route,
table or migration changed.

**Where the code is.** `lib/up/actions/delete.ts` (rules, the sender's side,
the receiver's side, the wording), `actions/wire.ts` (the kind),
`components/up/actions/message-actions.tsx` (menu item, confirmation, the
deleted line, `actionPreview` for the chat row). Shared files, call-ins only:
`message-store.ts` (`deletedBy`, `deletedAt`, `quoteDeleted`,
`LastMessage.deleted`; `previewOf` returns nothing for a deleted message),
`messenger.ts` (the action outcome may drop outbox entries and name
attachments to delete; reactions skip a deleted message; `keepQueued`),
`conversation.tsx` (the deleted line, the reduced menu, the quote's wording),
`chat-list.tsx` (one line: the row's preview asks `actionPreview` first).

**Departures from the README and the design.**

- **The outbox guard is implemented here**, because HD-10 had not landed it:
  `Messenger.deliver` no longer writes an outbox entry back (after preparing
  it, after a 409 or 502, or when the mesh carried it) once the entry has
  been removed. HD-10 still owns making "Delete for me" remove the entry.
- A message whose send was tried but not answered is shown as deleted (not
  removed) and a `delete` is sent after it: the device cannot know whether
  the first send landed.
- The chat list words a deleted last message neutrally even when you deleted
  it yourself: `last` does not record who deleted it.
- The retry of a failed attachment delete is in memory only, as the expiry
  sweep's already is (see design §4). Making both durable belongs with
  HD-10's sweep work.
- An admin's delete is judged against the roles the receiving device holds;
  a device that has not yet learned of a promotion ignores it.

**After `up-media` MD-1 merged** (attachments are stored and queued before
they are uploaded): deleting such a message for everyone before its upload
cancels the upload and the send, with nothing sent to the server at all;
deleting it while the upload is in flight lets the upload finish and then
takes the ciphertext off the server again. To make that hold, MD-1's
`uploadFirst` now re-checks the message and starts the upload inside the
queue deletes run in, and does not write the outbox entry back if it was
removed meanwhile. This also closes a race that was on `main` (about 1 run
in 24 of MD-1's "a photo deleted before it could be uploaded is never
uploaded"; 0 in 24 after).

An album of photos is one bubble (MD-1): "Delete for everyone" on it takes
back every photo in it, and is offered only when every one may be deleted.

**Tests.** `tests/web-console-next/src/up/actions-delete.test.ts` (11 tests:
the wire kind; a direct chat with a second device of the sender, reactions,
a reply and the preview; no reaction, edit or delete afterwards; the
attachment leaves the server by its uploader; a delete from the other member
and a late one are ignored; the menu's rule; an untried, an unanswered and a
refused send; a photo deleted before and during its upload; a group with an admin, a forged delete by a member, and the
uploader deleting the blob when an admin deleted). 
`tests/web-console-next/e2e/actions-delete.spec.ts` (two browsers: text and
photo, an album of two, reply quote, reactions, preview, the server's
attachment store, reload; three browsers: a group, admin and member).

**After AC-1's merge.** See "Live checks" at the end of this file.

**Not verified.** A real phone. Stage with signed-in accounts. An old client
receiving a `delete`. `orun validate` / `orun plan` (no CLI here).

## AC-3: forward, and select several messages

**What shipped.** The bubble menu gains "Forward" and "Select". Selection is
a mode of the thread with a bar: Copy, Forward, Delete for me, Cancel. The
forward picker takes one or more chats (or people with no chat yet). A
forward is a new encrypted `text` with `forwarded: true`; the bubble says
"Forwarded"; a photo, file or voice note is forwarded by its existing
attachment reference, so nothing is uploaded again. No server code, route,
table or migration changed.

**Where the code is.** `lib/up/actions/forward.ts` (what can be forwarded,
sending, the clipboard text), `actions/wire.ts` (`TextExtras`,
`decodeTextExtras`, `pickTextExtras`), `components/up/actions/selection.tsx`
(provider, bar, `SelectableRow`), `forward-dialog.tsx`, and two more items
in `message-actions.tsx`. Shared files, call-ins only: `wire.ts`
(`TextPayload extends TextExtras`; the text decoder calls
`decodeTextExtras`), `message-store.ts` (`StoredMessage extends TextExtras`),
`messenger.ts` (`sendText` takes `extras`; send, receive and retry copy
them), `conversation.tsx` (the thread is wrapped in `SelectionProvider`, a
message row is a `SelectableRow`, the bubble places `actions.header`).

**Departures from the README and the design.**

- "Long-press (or the menu) enters selection": the menu's "Select" does; a
  long-press on a phone still opens that menu first (it also holds the
  reactions), rather than selecting at once.
- The design said the store would keep a count of forwards per attachment.
  Instead, when one's own message with an attachment is deleted for
  everyone, the device looks for another stored message with the same
  attachment id and leaves the file on the server if there is one. No new
  stored state.
- A forward by someone else does not protect the file: see design §5a. The
  expiry sweep (`pruneExpiredMessages`, owned by the security lane's HD-10)
  does not check for forwards either; this lane did not change it.
- The picker lists the chat the messages are in too (forwarding into the
  same chat is allowed).
- **After `up-media` MD-1.** A photo's reference changes when its upload
  finishes, so a forward reads the message as it is stored at that moment;
  one's own photo that has not left yet cannot be forwarded; and a forwarded
  photo does not carry its place in an album. An album bubble forwards, or
  selects, every photo in it.

**Tests.** `tests/web-console-next/src/up/actions-forward.test.ts` (5 tests:
the wire field; a text and a photo to a person with no chat and to a group,
with one upload in all; what is skipped, a target that cannot be opened and
a retried forward; the file's lifetime with a forward on the same device;
the clipboard text). `tests/web-console-next/e2e/actions-forward.spec.ts`
(three browsers: select two, forward to a third member, the photo loads from
the one existing upload; one message to two chats; copy; delete two for me).

**Not verified.** What lands on the clipboard in a real browser (browsers
guard it; the text is unit-tested). A real phone. Stage with signed-in
accounts. `orun validate` / `orun plan` (no CLI here).

**Known limits and follow-ups (added with AC-4's pull request, after review).**

- *A forward depends on the original upload.* Forwarding is by reference
  (the README's decision): the copy points at the file the original sender
  uploaded. When that sender deletes their message for everyone, or it
  disappears on its timer, their device deletes the upload, and a forwarded
  copy stops opening for anyone who had not downloaded it yet. Those who
  had keep it for the life of the page. The bubble then shows "No longer
  available" in place of the photo, file size or voice player (the caption
  and the small preview, which travel in the message, stay): a download the
  server answers 404 or 410 is `AttachmentGone` (`lib/up/actions/gone.ts`),
  told apart from a failure worth retrying. Covered by
  `actions-forward.test.ts` (the rule) and a second test in
  `actions-forward.spec.ts` (three browsers: forwarded, original deleted
  for everyone, opened afterwards). Call-in: four small places in
  `components/up/attachments.tsx`.
- *The scan before an upload is deleted.* `attachmentUsedElsewhere`
  (`actions/delete.ts`) reads every conversation's history to see whether
  another message on this device points at the same upload. It runs only
  when a member deletes for everyone a message of their own that has an
  attachment, so it is rare, but it grows with the history. Follow-up, not
  done here: look the id up in an index instead, either the media lane's
  attachment index when MD-6 lands or a small one in the message store
  (a shared file; better changed once, with MD-6).

## AC-4: starred messages

**What shipped.** "Star" / "Unstar" in the bubble menu, a star beside the
time, a "Starred messages" section in Settings and a block in each chat's
info; a row opens the chat at the message. Stars are stored on the member's
devices only and synced between them by a new encrypted kind, `star`, sent
to the member's own other devices only. No server code, route, table,
migration or secret.

**Where the code is.** `lib/up/actions/star.ts`, `actions/wire.ts` (the
kind, and `isOwnDevicesKind`), `components/up/actions/starred.tsx` (the list
and the chat-info block), `open-at.ts` (open the chat at a message), two
more parts in `message-actions.tsx`. Shared files, call-ins only:
`message-store.ts` (`starredAt`), `messenger.ts` (a `star` is prepared,
retried and answered as FL-1's own-device notes are, and waits in the
receipt lane so it never holds up a message), `conversation.tsx` (one hook
call in the thread), `settings.tsx` and `routes.ts` (the new section: its
entry, icon, tile and group), `contact-info.tsx` and `group-info.tsx` (the
block).

**Departures from the README and the design.**

- "Synced to linked devices as an encrypted note-to-self message": the
  first build made a conversation with oneself, which needed the server to
  allow one. `up-flow` FL-1 then landed sends marked `ownDevicesOnly`, which
  do the same job with no server change and without waking a device, so the
  star now travels that way, in the chat the message is in. The server
  change was dropped before review.
- No index of starred messages: the lists walk the stored messages, as
  search does. Fine at today's sizes; an index would be a store change.
- The "open at this message" request is held in memory rather than in the
  address, so it does not survive a reload and cannot be shared as a link.
- A newly linked device does not receive earlier stars (see design §5b).
- A photo that is part of an album (up-media MD-1) is drawn inside the
  album's one bubble; starring and selecting work on single-message bubbles.

**Tests.** `tests/web-console-next/src/up/actions-star.test.ts` (5 tests:
the wire kind; two devices of one member and the other side, with every
send's address and its `ownDevicesOnly` mark checked; a star forged by the
other member; one device, then a second, with a star made while the server
cannot be reached; the lists, a backup, and delete for everyone).
`tests/web-console-next/e2e/actions-star.spec.ts` (two browsers: star,
nothing on the other side, Settings list, the jump across more than one
page of messages, chat info, unstar).

**Not verified.** Two real linked devices (the e2e runs one device per
member; the two-device sync is covered by the unit test). A real phone.
Stage with signed-in accounts. `orun validate` / `orun plan` (no CLI here).

## AC-5: message info, and group ticks that mean everyone

**What shipped.** An own message keeps a line per recipient (delivered,
read, read receipts off). In a group the ticks now wait for everyone: one
tick until every member still in the group has it, two when they all do,
coloured when every member who sends read receipts has read it. "Info" in
the menu of one's own messages shows each recipient's times and updates as
receipts arrive. A delivered receipt may carry `reads: false`. No server
code, route, table or migration changed.

**The stored format.** New own messages carry `format: 2` and complete
`receipts`. Messages stored before open unchanged and keep following the old
rule; nothing is rewritten at open and the record encryption is untouched.
The test "a history stored before this task" writes a store in the old
shape, reopens it, and checks what Message info and a late receipt do.

**Where the code is.** `lib/up/actions/receipts.ts` (the lines, the rule
for the ticks, the old-format rule, the rows for Message info),
`components/up/actions/message-info.tsx`, one more item in
`message-actions.tsx`. Shared files: `message-store.ts` (`receipts`,
`format`), `wire.ts` (`receipt.reads?: false`, kept by the decoder),
`messenger.ts` (a sent message starts with `sentState(…)`; a delivered
receipt says `reads: false` when read receipts are off; the receipt branch
calls `applyReceipt` instead of setting the status from the first receipt).

**Departures from the README and the design.**

- The README says "two ticks when every member's device has it". The lines
  are per member: the first of a member's devices to report counts. Waiting
  for every device would let one forgotten browser hold the ticks at one.
- `reads: false` is new on the wire (the design did not have it): without
  it "everyone with read receipts on has read it" cannot be known. It lets
  the sender of a message see that a recipient has read receipts off.
- The format mark is a field on the message (`format: 2`), not a store-wide
  version: old and new messages live side by side and no migration runs.
- A member's line is not removed when they leave; it is shown as "left the
  group" and no longer counted.
- The ticks are recomputed when a receipt arrives, not when membership
  changes: after someone leaves, a message they were holding at one tick
  moves on with the next receipt from anyone.

**Tests.** `tests/web-console-next/src/up/actions-receipts.test.ts` (11
tests: the rule, repeats, read receipts off, leaving and joining, forward
only, the wire field, a group of three with one member offline, a member
with read receipts off, a direct chat, the old stored format).
`tests/web-console-next/e2e/actions-info.spec.ts` (three browsers: one tick
while a member's tab is closed, two when she returns, coloured when both
have read, with Message info open throughout). The existing suites that
assert ticks in direct chats and groups pass unchanged.

**Not verified.** A real store from a browser that ran the previous version
(the old shape is reproduced in the test, not taken from a device). A real
phone. Stage with signed-in accounts. `orun validate` / `orun plan`.

## AC-6: mentions in groups

**What shipped.** In a group, "@" opens a member picker in the composer.
A mention is sent as member ids (`mentions`) and positions (`mentionSpans`)
inside the encrypted message, and is drawn with the member's current name.
A chat where a message mentioning you waits unread shows an @ mark on its
row, muted or not. On the send, the envelopes for a mentioned member's
devices carry FL-2's `mention: true`, so the server wakes them through a
mute. No server code, contract, route, table or migration changed here.

**Where the code is.** `lib/up/actions/mentions.ts` (finding, the "mentions
me" test, the row's mark, marking envelopes, drawing), `actions/wire.ts`
(the two `TextExtras` fields and their checks),
`components/up/actions/mention-picker.tsx`, `message-actions.tsx` (the
bubble's body with mentions marked; `MentionMark` for the chat row). Shared
files, call-ins only: `message-store.ts` (`ConversationRecord.mentioned`),
`messenger.ts` (`noteMention` on receive; the mark survives a sync and is
cleared by `markRead`; both `prepare` paths pass their envelopes through
`markMentions`), `conversation.tsx` (the composer takes `mentionable`,
calls `useMentionPicker`, shows its list and gives it the keys first; the
pane sends `findMentions(text, …)`; the bubble shows `actions.body`),
`chat-list.tsx` (one line: `MentionMark`).

**Departures from the README and the design.**

- **The flag on the send is FL-2's**, per envelope, not the request-level
  `mentionedUserIds` this epic's design first named (and told the
  orchestrator in AC-1's READY). FL-2 landed first; its mark wakes only the
  people mentioned. The request-level field was built, then removed before
  review.
- `mentionSpans` was added to the design's `mentions: string[]` so the name
  can be redrawn; "mentions me" is still `mentions.includes(selfId)`.
- Nothing here shows a notification of its own: the wake-up is the
  server's content-free push, which FL-2 now holds back for a muted chat
  unless the envelope is marked.
- A caption does not mention; an edit drops mentions; a forward does not
  carry them.

**Tests.** `tests/web-console-next/src/up/actions-mentions.test.ts` (11
tests: finding names; the wire fields and their checks; drawing with
current names; a group of three with a muted member, whose envelope alone
is marked, a sync and a read; an open chat and the sender's other device;
an edit and a retry; `markMentions`). `tests/web-console-next/e2e/actions-mentions.spec.ts`
(three browsers: the picker by keys and by press, a muted row's mark, the
bubble, the marked envelope). The server's side of the mark is FL-2's and
is tested there (`tests/messaging-worker/src/mutes.test.ts`).

**Not verified.** A real push reaching a muted, mentioned phone (needs the
owner's push keys and a phone). The "current name" redraw in a browser
(unit tested). A real phone's keyboard with the picker. Stage with
signed-in accounts. `orun validate` / `orun plan`.

## AC-7: polls

**What shipped.** The composer's paperclip opens an attach menu with "Photo
or file" and "Poll". A poll has a question and 2 to 12 options, one answer
or several. It is a `text` with a `poll` field and a plain-text body; a vote
is a new encrypted kind, `poll-vote`, carrying the voter's whole choice.
Each device keeps the latest vote per person on the poll's stored message
and shows counts and bars in the bubble, live. No server code, route, table
or migration changed.

**Where the code is.** `lib/up/actions/polls.ts` (sending, voting,
receiving, the tally), `actions/wire.ts` (`TextExtras.poll`, `validPoll`,
`poll-vote`, and `StoredExtras`: what the store keeps beyond what travels),
`components/up/actions/poll.tsx` (the bubble's poll and the dialog),
`attach-menu.tsx`. Shared files, call-ins only: `message-store.ts`
(`StoredMessage extends StoredExtras`), `conversation.tsx` (the composer's
paperclip button is now `<AttachMenu>`; the composer takes the chat's id).
The bubble shows the poll through the `actions.body` it already asked for.

**Departures from the README and the design.**

- **The paperclip is a menu** in a chat's composer (it was a button that
  opened the picker). "Photo or file" is its first item. The media lane's
  hidden file input and everything behind it are unchanged; a composer with
  no chat keeps the plain button.
- Votes are ordered by the voter's own clock (`sentAt`), not by the
  server's time for the envelope as the design first said: all of a
  person's votes come from that person, and this keeps the device that
  voted and the devices that received the vote in agreement.
- Polls cannot be edited or forwarded.
- The bubble shows counts, not who voted for what (the store has it).

**Tests.** `tests/web-console-next/src/up/actions-polls.test.ts` (9 tests:
the poll field and the vote on the wire; drafting; a group of three voting,
changing and withdrawing; several answers and a member who was offline; a
late, a repeated and an ill-fitting vote; delete for everyone).
`tests/web-console-next/e2e/actions-polls.spec.ts` (three browsers in a
group: the attach menu, the dialog's checks, three votes, a changed vote, a
withdrawn one, a reload).

**Not verified.** A real phone (the dialog above the keyboard). An older
client showing the plain-text body (covered by the body being ordinary
text). Stage with signed-in accounts. `orun validate` / `orun plan`.

## AC-8: share a location or a contact

**What shipped.** The attach menu offers "Location" and "Contact". A
location is one point the device gives when the member asks, shown before
it is sent, optionally named, and drawn as a card with the coordinates and
a link into the device's own maps app; no map is fetched. A contact is a
member of the workspace, drawn as a card that opens their profile. Both are
`text` messages with one more field and a plain-text body.
`Permissions-Policy` now allows geolocation for this origin only; Android
and iOS declare the when-in-use location permission. No server code, route,
table or migration changed.

**Where the code is.** `lib/up/actions/share.ts` (sending, the plain-text
bodies, the maps link, the words for a refusal), `actions/wire.ts`
(`TextExtras.location`, `.contact` and their checks),
`components/up/actions/share.tsx` (both cards and both dialogs), two more
items in `attach-menu.tsx`, two more cases in `message-actions.tsx`'s body.
`apps/web-console-next/src/lib/csp.ts` (the header),
`apps/mobile/android/app/src/main/AndroidManifest.xml`,
`apps/mobile/ios/App/App/Info.plist`. No shared messenger file changed.

**Departures from the README and the design.**

- "Opened in the device's own maps app": Apple devices get Apple Maps'
  link, everything else the `geo:` scheme. A desktop with nothing
  registered for `geo:` does nothing on the link, so the card also has
  "Copy coordinates".
- Android's `ACCESS_FINE_LOCATION` lost its `maxSdkVersion="30"`: it was
  there only for the mesh on old Android, and is now also what "Location"
  asks for on every version. `BLUETOOTH_SCAN` keeps `neverForLocation`.
- The coordinates are rounded to five decimal places before they leave the
  device.
- The contact picker lists every member, the sender included.

**Tests.** `tests/web-console-next/src/up/actions-share.test.ts` (9 tests:
both fields on the wire and their checks; a place sent, rounded, not
editable, and gone when deleted for everyone; a contact; both forwarded as
what they are; the maps link per platform; the words for a refusal; the
header; the two native declarations and their wording).
`tests/web-console-next/e2e/actions-share.spec.ts` (two browsers, with the
browser's location permission granted to one: the header, the dialog, the
point shown then sent, the card and its link, no image and no outside
request; a contact card opening the profile).

**Not verified.**

- On a real Android or iOS device: that the system prompt appears with
  this wording and that the WebView then answers `getCurrentPosition`. The
  declarations are what Capacitor's WebView needs; nothing here could run
  it.
- A refusal of the permission in a browser (the words are unit-tested; the
  engines differ in how a test can refuse).
- That the store listings' data-safety forms name location: an owner task
  when the store accounts exist. What to declare is written down in
  `apps/mobile/docs/runbook.md` ("Before a store submission: location"),
  added with AC-9's pull request.
- Stage with signed-in accounts. `orun validate` / `orun plan`.

**Fixes to earlier tasks carried in AC-8's pull request.**

- *AC-6, product:* the @ list came back after Escape whenever the chat
  redrew (a message or a tick arriving), because its effect ran each time
  the chat rebuilt the members array. Escape is now remembered for that
  "@" until it is deleted or another is typed, and the effect follows the
  text only. `actions-mentions.spec.ts` has a message arrive after Escape
  and checks the list stays closed (it fails without the fix).
- *AC-4, test only:* `actions-star.spec.ts` failed for an hour twice a day.
  Its filler messages ended in a number and a bubble's text is followed by
  its time, so at 4:02 "Later message 6" read "Later message 64:02" and
  the search for message 64 found two. The filler text now ends in a word.
- *HD-10's header test* pinned `geolocation=()`; AC-8 is the task that
  allows location for this origin, so the expected header is now
  `camera=(self), geolocation=(self), microphone=(self), payment=(), usb=()`.

## AC-9: ask for a message again

**What shipped.** A message that would not decrypt offers "Ask to send
again". The request is an encrypted message to the chat naming the sender
and the server's time of the envelope; a device of the sender that still
has the message starts a fresh session with the asking device (a new
prekey bundle) and sends the message to that device alone, and it takes
the placeholder's place. Requests are limited per chat on both sides. No
server code, route, table or migration changed.

**Where the code is.** `lib/up/actions/resend.ts` (asking, answering, the
limits, which envelope gets what, finding the placeholder),
`actions/wire.ts` (`resend-request`, `resend-skip`, `text.resentFor`; the
stored `serverAt` and `resendRequestedAt`), `actions/host.ts`
(`renewSession`), `components/up/actions/resend.tsx` (the button). Call-ins
in shared files: `messenger.ts` (the host's `renewSession`; `prepare`
hands a resent text to `resendEnvelopes`; the send's answer is kept as
`serverAt`; a received text with `resentFor` takes its placeholder's place
and time and adds no unread), `conversation.tsx` (one line in the
undecryptable bubble).

**Departures from the README and the design.**

- The design's first sketch named the envelope's `receivedAt` and the
  sender's device number. The request carries the member and the time
  only; each of the sender's devices looks for itself.
- "Sends it again in a fresh session": the fresh session is pairwise, with
  the asking device only, and the message goes to that device only. Every
  other device gets an empty `resend-skip`, because the server accepts a
  send only when it names every device.
- In a group a request is answered only for a message whose recorded
  recipients include the asking member, so a message from before AC-5 (no
  recorded recipients) is not sent again in a group.
- The limits are five an hour per chat each way, kept in memory.
- In a group closed to everyone but admins (GR-2), a non-admin's earlier
  message cannot be asked for again: sent again it would be a post from
  someone who may not post, which every device drops, so their device
  does not answer.

**Test doubles changed.** `tests/web-console-next/e2e/fake-up-server.ts`
gained `garbleNextFor` (damage the next send's ciphertext for a member).
`tests/web-console-next/src/up/chat-harness.ts`'s fake crypto now starts
its counters again when the peer starts a fresh session, as libsignal
does; before, a second session's first message read as a repeat.

**Tests.** `tests/web-console-next/src/up/actions-resend.test.ts` (10 tests:
the wire shapes and their checks; a direct chat end to end with position,
unread count, ticks, the bundle fetch and what the server was sent; a
message the sender no longer has or has deleted; both limits; requests for
someone else's message or a time nothing was sent at; one's own other
device; a group, where only the asking device is sent the message and the
sender key reaches it again; a later joiner's request refused; a group
since closed to non-admins, where an admin's message is still answered and
a member's is not).
`tests/web-console-next/e2e/actions-resend.spec.ts` (two browsers with the
real crypto: one ciphertext damaged on the way, the placeholder, the
request, the message in its place, and the chat carrying on both ways).

**Not verified.**

- A real failure in the field: the tests damage a ciphertext; a session
  that has truly drifted (a restored backup, a reinstalled app) was not
  reproduced.
- A group in real browsers (unit-tested with the fake crypto only).
- An attachment sent again (the payload carries the same attachment key
  and id; not exercised in a test).
- Stage with signed-in accounts. `orun validate` / `orun plan`.

## Live checks

What was looked at on the deployed environments after each merge, without
signing in (only the two stage test accounts exist, and these sessions do
not use them).

| After | Run on `main` | Stage | Prod |
|---|---|---|---|
| AC-1 (#73, `57da03f`) | all 13 checks green, no re-run needed (plan; dev, stage and prod lanes; the tests lane; five browser engines; Android and iOS builds) | `/up-build.json` names commit `57da03f`; the app and the API's `/health` answer 200; the workspace bundle it serves contains the edit dialog ("Edit message", `menu-edit`) | `/up-build.json` names commit `57da03f` |
| AC-2 (#77, `f35c9c2`) | all checks green (plan; dev, stage and prod lanes; the tests lane; unit tests; five browser engines; Android and iOS builds) | `/up-build.json` names commit `f35c9c2`; the app and the API's `/health` answer 200; the workspace bundle it serves contains "Delete for everyone", `menu-delete-everyone` and "This message was deleted by an admin" | `/up-build.json` names commit `f35c9c2`; the app answers 200 |
| AC-3 (#83, `3016974`) | all 14 checks green (it had not started when AC-4's pull request went up: the runners' queue was long) | serves `035456c`, a later merge that contains it; the app and the API's `/health` answer 200; the workspace bundle contains the forward dialog and the selection bar (`forward-dialog`, `menu-forward`, `selection-forward`) | serves `035456c` |
| AC-4 (#88, `696c2cb`) | all 8 checks of its run green (the deploy waited about two hours in the runners' queue) | serves `b638528`, a later merge that contains it; the API's `/health` answers 200; the workspace bundle contains the star menu and the starred list (`menu-star`, `starred-row`) | serves `b638528` |
| AC-5 (#96, `3c66dde`) | all 15 checks green | serves `6959935`, a later merge that contains it; the API's `/health` answers 200; the workspace bundle contains the message info dialog ("Message info", `message-info-read`) | serves `6959935` |
| AC-6 (#99, `b9f1848`) | all 10 checks of its run green. A later run on `main` (for `9386805`) went red once on mobile-safari in `actions-mentions.spec.ts`: the @ list reopening after Escape, fixed in AC-8's pull request | serves `6959935`, which contains it; the bundle contains the @ list (`mention-picker`, `mention-option`) | serves `6959935` |
| AC-7 (#102, `3860649`) | the deploy lanes, unit tests and both app builds green; all five browser jobs red, each at `actions-star.spec.ts` with "resolved to 2 elements": they ran between 16:14 and 16:22 UTC, the hour in which that spec's filler text collided with the time (fixed in AC-8). Nothing of AC-7's failed | serves `d6c4b07`, a later merge that contains it; the API's `/health` answers 200; the workspace bundle contains the attach menu's poll item (`attach-poll`) | serves `d6c4b07` |
| AC-8 (#105, `7415411`) | 12 checks green and three still running when AC-9's pull request went up; none red | serves `346e7fe`, a later merge that contains it; the API's `/health` answers 200; `/login` answers with `Permissions-Policy: camera=(self), geolocation=(self), …`; the workspace bundle contains the attach menu's location and contact items (`attach-location`, `attach-contact`) | serves `346e7fe` |

AC-9's own row is given in the lane's closing report rather than in a
further pull request.

Not checked live: an edit or a delete for everyone between two signed-in
accounts.
