# up-flow (FL): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| FL-1: Chat actions by long-press and swipe | Merged | #76 |
| FL-2: Mute that mutes | Merged | #80 |
| FL-3: Drafts | Built; in review | (this pull request) |
| FL-4: Search that lands on the message | Not started | |
| FL-5: Where the new messages start | Not started | |
| FL-6: The web app opens with no network | Not started | |
| FL-7: Badges and sounds | Not started | |
| FL-8: Keyboard shortcuts | Not started | |

## FL-1: chat actions by long-press and swipe

**What shipped**

- `specs/epics/up-flow/design.md`, for the whole epic.
- A chat's five actions (pin, mute, archive, mark as unread, delete chat)
  from one list (`lib/up/flow/chat-actions.ts`), offered four ways:
  - a **long-press** on a row (touch or pen, 500 ms) opens a bottom sheet
    with 48 px rows;
  - a **swipe** on a row, drawn per platform (`useNavStyle`): Apple's reveals
    buttons that stay (left: Archive; right: Pin, Mute); Material's acts when
    let go past 96 px or 35% of the row (left: archive; right: pin);
  - the **hover button** and **right-click**, for a mouse. The hover button
    is now `display: none` unless the device has a mouse and the window is
    641 px or wider, so on a phone it no longer sits over the unread pill
    taking taps;
  - a list of rows in **contact info** and **group info**.
- **Mark as unread**: `markedUnread` on the conversation record; the row
  shows the pill with no number; the Unread chip and the Chats tab's badge
  count it; opening the chat clears it.
- **Delete chat**, with a confirmation that says what happens: every message
  of the chat is deleted from this device and the member's linked devices;
  the conversation stays on the server and a group is not left; the chat
  returns to the list when something new arrives in it.
- **Linked devices.** A new wire kind `chat-sync` carries pin, archive, mark
  as unread and delete to the member's other devices only. The send is marked
  `ownDevicesOnly`, a new optional field of the send request: messaging-worker
  then requires the envelopes to name exactly the caller's other active
  devices, delivers to nobody else and sends no push. A device applies a
  `chat-sync` only from its own member. No new route, table or migration.
- The gestures' arithmetic is in `lib/up/flow/gestures.ts`, apart from the
  DOM; the strings are in `lib/up/flow/strings.ts`, each sentence whole.

**Also fixed, because the new tests met it**

- Archiving the only chat in the list hid the "Archived" entry (the empty
  list's note replaced the list), so the chat could not be reached again
  without a search. The entry now shows whenever there are archived chats.

- A note for own devices is not handed to the offline mesh (`mesh-api.ts`,
  one guard): the mesh checks a send against every device of the
  conversation, which such a note never names, so it waits for the server.

**Departures from the contract and the design**

- Mute is still "always" only: the three durations and the server's part are
  FL-2. The mute action is in every menu already, and `chatMuted` already
  treats a mute whose time has passed as over.
- Pin, archive and mark as unread also reach linked devices. The contract
  asks for that only of delete; the same note carries all four.
- The contract says "pin or mute" on the other side of a swipe: Apple's style
  shows both, Material's one (pin), because a Material swipe acts on release
  and can only mean one thing.
- Opening a chat on one device still does not clear its unread count on the
  member's other devices (it never did). Only a hand-set mark travels. A
  "read here, read everywhere" note would fit the same `chat-sync`; it is
  not in any FL contract.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-chat-actions.test.ts` (23): the
  gesture arithmetic for both platforms; the actions and their wording; the
  record changes; the wire kind round-trips and an unknown change is
  ignored; and, over the real Messenger with the in-process server and three
  devices: delete empties the chat on the deleting device and the linked one
  while the other member keeps theirs and receives no envelope; pin, archive
  and unread reach the linked device; a member with one device sends
  nothing; a `chat-sync` forged by the other member changes nothing; a
  message that reached the linked device after the deletion survives it.
- Worker, `tests/messaging-worker/src/own-devices.test.ts` (7): the envelope
  list must be exactly the caller's other devices, in a direct chat and a
  group; anyone else's device is refused with 409 and nothing stored; no
  push; not combinable with `ephemeral`.
- Browser, `tests/web-console-next/e2e/chat-row-actions.spec.ts`, at 390 px
  with touch: the hover button is hidden and a tap at the row's right edge
  opens the chat; long-press opens the sheet (targets at least 44 px) and
  does not open the chat; both platforms' swipes; mark as unread and its
  badge; archive and back; contact info and group info; delete with its
  confirmation, across a reload, and the chat's return on a new message. A
  third test drives Chromium's real touch input (not synthetic pointer
  events) through a long-press and a swipe.
- The whole console suite on Chromium locally; the five engines in CI.

**Not verified**

- A real phone: the feel of the swipe, the haptic tap in the native apps,
  and that iOS Safari's own long-press preview stays away
  (`-webkit-touch-callout: none` is set; only a device shows it).
- Two real linked devices on stage: the stage test accounts have one browser
  each in these sessions.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

**After the merge (FL-1)**

- Merged as `6acee66` (#76) with all 19 checks green. The run on `main` for
  that commit (CI, Messenger shell, Native app builds) finished green.
- Live, 2026-12-23: stage and prod both serve the build of `98cc9b4` (the
  next commit on `main`, which contains FL-1). Every one of the 121 scripts
  listed in each environment's `/up-build.json` was fetched and matches its
  published hash, and FL-1's code (the sheet, the swipe buttons, `chat-sync`,
  `ownDevicesOnly`) is in the served bundle. Both edges answer `/health` 200.
  Not done there: signing in. The check needs no account, and the gestures
  themselves need a phone.

## FL-2: mute that mutes

**What shipped**

- Muting asks for how long: 8 hours, 1 week or Always (`flow/mute.ts`), from
  the sheet, the menu, Apple's swipe button and the info screens. Unmuting
  does not ask. The row's bell and the info screen say until when. A mute
  whose time has passed is not a mute: `chatMuted` compares the time, so
  nothing has to run when it ends.
- **The server.** Migration `370_messaging_conversation_mutes` (one row per
  conversation and member: conversation id, user id, workspace, end time or
  null for always, when it was set). `PUT
  /v1/organizations/{org}/conversations/{cnv}/mute` (`{ until }`: an ISO
  time within 366 days, `"forever"`, or `null` to unmute; a member of the
  conversation, for themselves; anyone else gets the same 404 as a
  conversation that does not exist) and `GET
  /v1/organizations/{org}/conversation-mutes` (the caller's own). Both are in
  the authorization table, the edge's route table, the retention page and
  the privacy policy's list. The retention sweep deletes mutes whose time has
  passed; account deletion deletes a member's.
- **The push.** After the envelopes are stored, the send path leaves out the
  Web Push, APNs and FCM wake-up for devices of members who have the
  conversation muted, unless that device's envelope carries `mention: true`.
  It reads the mutes after the answer has gone and only when there is a push
  to send; if the read fails, everyone is pushed.
- **The member's other devices.** A `chat-sync` change `muted` carries it at
  once; a device linked or restored later takes the server's list when it
  syncs its conversations. A mute the server has not confirmed
  (`muteSynced: false`) is sent again on every sync and is never overwritten
  by the server's older list.

**Departures from the design and the README**

- The mention mark is on the envelope (`envelopes[i].mention`), not one flag
  on the send, so that a mention wakes only the people mentioned. The README
  says "unless the sender marks it as a mention"; this is the narrower
  reading, put to the orchestrator as `QUESTION FL-2`. Until AC-6 sets it, no
  envelope carries it and a muted chat is silent for everything.
- Removal from a workspace does not delete a member's mute rows (the design
  said it would): nothing is pushed to someone who is not a member, and the
  rows go with the conversation, the account, or the sweep. The security
  lane's removal work (HD-8) can add the table to its list.
- "Each chat can choose its own notifications" (the contract's goal) is met
  by per-chat mute with its three durations; there is no per-chat sound or
  preview setting (out of scope in the README).
- No in-app sound exists yet to silence: FL-7 adds it and reads `chatMuted`.

**Verified**

- Worker, `tests/messaging-worker/src/mutes.test.ts` (7): set, change, clear
  and list; exactly five columns kept; refusals (past, too far, not a time,
  not in the conversation); no push to any device of a member who muted, the
  others still pushed, the envelopes all stored; a mention goes through to
  the mentioned member only; a mute past its time silences nothing and is
  swept; account deletion. The route, table and retention lists that tests
  hold to each other were updated and pass, `no-plaintext` included.
- Unit, `tests/web-console-next/src/up/flow-mute.test.ts` (13): the
  durations; ending on its own; the wording; the wire change; and over the
  real Messenger: a mute on one device reaches the server and the linked
  device and silences the push for both; a timed mute and an unmute; a mute
  made while the server is unreachable is told later and not undone; a device
  added afterwards learns it from the list.
- Browser, `tests/web-console-next/e2e/mute.spec.ts`, at 390 px: the sheet's
  Mute asks, with 44 px targets; 8 hours reaches the server as an end time
  eight hours on; it survives a reload; with the app closed a new message is
  stored and not pushed; contact info says until when and unmutes; a mute
  removed on the server is removed here on the next sync; unmuted, the push
  goes out.

**Not verified**

- A real push: stage and prod need VAPID keys and the APNs and FCM secrets
  for any push to exist (the owner's list). The skipping is tested against
  the worker with a stand-in push service.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

**After the merge (FL-2)**

- Merged as `b6bc690` (#80) with every check green. The run on `main` for it
  was still going when FL-3's pull request was opened; the live check is
  recorded with FL-4.

## FL-3: drafts

**What shipped**

- What is typed and not sent is kept per chat: `draft` on the conversation
  record, sealed in the message store (`flow/drafts.ts`,
  `Messenger.setDraft`). The composer starts from it (`use-draft.ts`); a
  change is written 300 ms after typing rests, and at once when the text is
  emptied, the chat is left, or the page is hidden or closed.
- The chat row shows "Draft:" and the text in place of the last message,
  except in the open chat. A chat with a draft is listed even when it has no
  messages, and is not moved up by it.
- Sending or clearing the text removes the draft. Delete chat removes it.
  The panic wipe deletes the database it lives in.
- It stays on the device: no request, no envelope, not in a `chat-sync`,
  and `portableConversation` leaves it out of a backup.

**Departures from the design as first written (design.md §3 now says this)**

- The draft is a field of the conversation record, not a new `drafts` object
  store, so the store's version and shape do not change and there is no
  upgrade step to get wrong. The contract's "the stored format" rule
  (PROGRAM.md) is met by an older record simply having no `draft`.
- Text only: a reply being composed is not kept with the draft.
- The composer in `conversation.tsx` gained two optional props
  (`initialText`, `onTextChange`) and a `key`; nothing else there changed.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-drafts.test.ts` (8): the record
  rules; listing and order; a backup, Delete chat and a server merge; the
  draft survives the store being closed and reopened and is ciphertext on
  disk; setting one makes no request and no envelope and neither the linked
  device nor the other member has it; destroying the message database leaves
  nothing.
- Browser, `tests/web-console-next/e2e/drafts.spec.ts`: two chats each keep
  their own text across switching, a reload, and closing and reopening the
  window; the row says "Draft:"; nothing is sent meanwhile; sending and
  clearing remove it, across a reload; at 390 px, typing and going back at
  once (inside the 300 ms) still keeps it.

**Not verified**

- The native apps being killed by the system mid-word: the write on
  "page hidden" is best effort there as anywhere.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.
