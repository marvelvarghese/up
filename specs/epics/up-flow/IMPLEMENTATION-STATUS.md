# up-flow (FL): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| FL-1: Chat actions by long-press and swipe | Merged | #76 |
| FL-2: Mute that mutes | Merged | #80 |
| FL-3: Drafts | Merged | #84 |
| FL-4: Search that lands on the message | Merged | #97 |
| FL-5: Where the new messages start | Merged | #101 |
| FL-6: The web app opens with no network | Merged | #109 |
| FL-7: Badges and sounds | Built; in review | (this pull request) |
| FL-8: Keyboard shortcuts | Built; in review | (this pull request) |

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
- The run on `main` for `b6bc690`: the migration (`db-migrate`, stage and
  prod) and every deploy succeeded. Two test jobs on that run failed in other
  lanes' suites (`media-send.test.ts`; `actions-edit.spec.ts` on WebKit);
  both were green on the next commit on `main` (`9078d51`), and neither
  touches anything FL-2 changed.
- Live, 2026-12-23: stage and prod both serve the build of `ccdbb7b` (after
  FL-2), all 118 script chunks match the hashes in `/up-build.json`, and the
  mute choices are in the bundle. On both API edges `/health` answers 200,
  and `PUT …/conversations/{id}/mute` and `GET …/conversation-mutes` answer
  401 without a session where an unknown route answers 404: the routes are
  deployed. Not exercised with a signed-in account (no account was created,
  and no sign-in code is available to this lane), so that a muted chat sends
  no push on stage is still shown only by the tests.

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

## FL-4: search that lands on the message

**What shipped**

- **The scan** (`flow/search.ts`): batched (a turn for the page every 200
  messages), abortable, newest first across chats by merging a page of each,
  stopping as soon as it has enough, with a cursor to continue. The list's
  search uses it for thirty hits; a new keystroke aborts the scan before it.
  `MessageStore.searchMessages` (which read and opened every message at
  once) is no longer called by the app.
- **Search inside a chat** (`flow/chat-search.tsx`): a button in the chat's
  header opens a bar with the field, "2 of 7", older and newer, and close.
  It opens on the newest match; each step goes to that message.
- **The thread's window** (`flow/thread-window.ts`, `use-thread-window.ts`)
  replaces `useThread` for the conversation screen: one unbroken run of the
  history that can be extended either way and moved to any message.
  `MessageBackend.pageAfter` and `MessageStore.pageAfter` read forwards.
- **Landing on a message**: a result from the list, a search step and a
  tapped quote all go through the same path. Near the window (within 600
  messages) what lies between is loaded; further away the window moves there
  and a "Latest messages" button returns to the end. The message is centred
  and highlighted for two seconds. A quote whose original is gone says so.
- A result asks for its message in memory (`flow/jump.ts`): no id in a URL.

**Found and fixed on the way**

- The paging fault the audit named: an update to a message older than the
  loaded page joined the list and made "load older" start from it, skipping
  everything between. The window ignores a change to a message it does not
  hold. (`useThread` in `messenger-provider.tsx` still has the old behaviour
  and is no longer used by the conversation screen.)
- A stale "keep my place" marker: when "load older" found nothing, the
  marker stayed and the next change (a message just sent) was treated as an
  older page arriving, so the thread did not follow the new message. It now
  applies only when something was added above.
- `scrollIntoView` on a message near the top also scrolled a clipped
  ancestor, pushing the end of the thread off screen. The thread now scrolls
  itself only.

**Departures from the design as first written (design.md §4 now says this)**

- No `?m=<id>` on the route: the request is in memory, which keeps message
  ids out of URLs and needs no change to routing.
- "Loading what lies between" has a bound (600 messages). Beyond it the
  window moves instead of loading thousands of bubbles; reading on from
  there joins the end again page by page.
- The match is highlighted as a whole message; the word itself is not
  marked inside the bubble.
- HD-10 was not on `main` when FL-4 was built, so FL-4 built the scan and
  fixed the paging fault itself, as the brief allowed; the orchestrator was
  told so HD-10 can leave both out. The five-second expiry sweep is still
  HD-10's.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-search.test.ts` (17). The scan:
  newest first across chats and continuing from a cursor; only the chats it
  is given; with 20,000 stored messages it finds a word that is only in the
  oldest message while pausing after every batch (100 pauses), stops after a
  fraction of the history for a common word, and reads nothing more once
  aborted. The window: no gap when extended; a message 200 back is reached
  by loading what lies between; one 960 back moves the window, which then
  reads on both ways to rejoin the end; a missing message leaves it alone; a
  change to a message older than the window does not join it.
- Browser, `tests/web-console-next/e2e/search-jump.spec.ts`, with a chat of
  92 messages so the first is not loaded after a reload: search inside the
  chat with older and newer and "No matches"; every message between the
  matches is on screen in order; a reply follows to the end; after another
  reload a tapped quote goes to its unloaded original; a result from the
  list opens the chat at the message (two panes, and 390 px); a message that
  arrives meanwhile does not pull the thread away.

**Not verified**

- A real device with tens of thousands of messages: the scan's speed there
  (the test's store is in memory; IndexedDB reads are slower, which is what
  the batching and the early stop are for).
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

**Also in FL-4's pull request (owed from FL-1 and FL-2)**

- FL-2's `mutedMembers` asked the database about a group with one bound
  parameter per member, and D1 takes at most 100: for a group with 97 or
  more members to push to, the read failed, the send fell back to pushing
  everyone, and a muted chat buzzed. It now reads the conversation's muted
  members (bounded by its size) and filters in memory. A test asks about 150
  members through an executor that refuses more than 100 parameters.
- FL-1's "with a real finger" browser test failed about one run in three on
  a busy machine, in CI too. Cause: its swipe lifted the finger while still
  moving, which starts a fling, and Chromium does not turn a tap into a
  click while a fling runs; on a slow machine the next tap (on "Archived")
  landed inside it. The swipe's events now carry their own times and the
  finger rests before lifting, and the test waits for the archived list
  before tapping a row in it. 60 of 60 runs pass under six busy loops, where
  the old test failed 4 of the first 5.
- A possible polish, not done: a person who flicks a row to archive it and
  taps "Archived" at once may have that tap taken by the browser the same
  way (a tap during a fling stops the fling and is not a click). The row
  already sets `touch-action: pan-y`, so the page does not scroll sideways
  during the swipe; whether a phone's browser still counts the lift as a
  fling there has only been seen with Chromium's synthetic touch, not with a
  finger. Worth doing only after it is seen on a phone: the remedy
  (cancelling the touch sequence when the swipe is taken) changes how every
  row swipe ends and would need a phone to check as well.

**After the merge (FL-3)**

- Merged as `b638528` (#84), 14 of 14 checks green on its head.
- Live, 2026-12-23 13:50 UTC: not yet. The run on `main` for `b638528` was
  still queued (the runners are busy), and stage and prod both served the
  build of `74d58c1`, the commit before it (119 of 119 chunks matching
  `/up-build.json`, both edges' `/health` 200). FL-4 merged as `a7753d0`
  (#97, 18 checks green) with its run queued too. Both are checked again
  with FL-6.

## FL-5: where the new messages start

**What shipped**

- **The divider** (`flow/unread.ts`, `thread-extras.tsx`): opening a chat
  with unread messages puts "Unread messages" above the first of them and
  opens the chat there, reading further back when the first unread message is
  not in the first page.
- **The way back**: a round button at the bottom right whenever the thread is
  scrolled up, with the number of unread messages still below. It replaces
  the "new messages" pill.
- **Read receipts for what was shown**: an observer reports the messages
  that have been on screen (`use-shown-messages.ts`) and
  `Messenger.markShown` sends a read receipt for each, however old.

**Found and fixed on the way**

- Read receipts waiting together were merged into one receipt and cut off at
  500 ids, the rest silently dropped. Now nothing is cut off.
- The way back scrolled smoothly, which put every message it passed on screen
  and so acknowledged all of them as read. It now goes straight to the end.
- The thread's scroll logic handles "go to this place" (the divider, a
  search hit, a quote) before anything else, so a pending jump can never be
  left over for a later change to pick up.

**Seen, and left to the actions lane**

- Choosing "Reply" from a message's menu returns keyboard focus to the
  menu's button on that message when the menu has closed, not to the
  composer; the browser then scrolls that message into view. A reply typed
  and sent faster than the menu closes is followed to the end and then
  pulled back up. The search test waits for the menu, as a person does.

**Departures from the contract and the design**

- Opening a chat still sends read receipts for its newest page whether or
  not each of those is on screen, as before FL-5. The contract asks that
  every shown message gets one, which is now true; it does not ask to stop
  the older behaviour, and several existing tests rely on it.
- Photos folded into one album bubble are reported as shown by their first
  photo; the others get their receipt from opening the chat (newest page)
  or not until MD's album bubble exposes each photo's id.
- The position is found from the unread count, not kept as a "read up to
  here" key on the record (the design allowed either).

**Verified**

- Unit, `tests/web-console-next/src/up/flow-unread.test.ts` (9): the first
  unread message for any count, and when it is further back than what is
  loaded; what is still unread below; which shown messages are owed a
  receipt; and over the real Messenger: opening reads the newest sixty,
  showing an older message reads that one too, nothing is sent twice, for
  one's own messages or with receipts off; three receipts waiting together
  (1,006 ids) all arrive.
- Browser, `tests/web-console-next/e2e/unread-divider.spec.ts`: with 90
  unread messages the chat opens at the divider, which sits between the last
  read message and the first unread one; the button's count matches what is
  not yet on screen; on the sender's side the first unread message turns to
  "read" while one that was never on screen and is older than the newest
  page stays "delivered", through the jump to the latest, until it is
  scrolled to; a message arriving meanwhile is counted and does not move the
  thread.

**Not verified**

- A screen reader's reading of the divider and the button (they carry
  `role="separator"` and a full label; nobody has listened to them).
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

**Rebuilt on main before the pull request**

- AC-5 (per-recipient receipts and group ticks) and HD-9 (the mailbox hands a
  backlog over 500 at a time) landed first. FL-5's receipts go through the
  same `read` receipt as before and its tests pass on top of AC-5. A new
  test puts 520 messages in a device's mailbox while it is away: on return
  all 520 are unread, the newest page reports the first unread as further
  back than loaded, and within the look-back the divider lands on the
  backlog's first message, straight after the last one that was read. The
  fake server delivers the whole backlog on connect; the real mailbox's
  paging by acknowledgement is HD-9's own test.
- Main moved again while the pull request was in review (AC-6, GR-1, SF-1,
  HD-10, CL-2) and it was merged in once. Two things followed. HD-10 drops
  an outbox entry that has waited a week, and one receipts test had seeded
  its waiting receipts with a date in 2000; they now carry a recent one.
  CL-2 stores a call as a message of kind `call` and counts a missed
  incoming call as unread: `countsAsUnread` now counts exactly that (and no
  other call notice), so the divider and the button's count treat a missed
  call as any other unread message. A unit test covers each kind of call.

## FL-6: the web app opens with no network

**What shipped**

- `public/sw.js` now keeps the build's static files (each checked against
  the hash `/up-build.json` publishes) and one copy of the app's page per
  workspace, and answers from them when the network cannot be reached.
  Pages are network-first; the API edge and every other origin are not
  touched; a new build replaces the caches. Design §6 has the rules.
- `scripts/build-hashes.mjs` stamps the worker with the build's name, so a
  new build is a new worker, and publishes the stamped worker's hash.
- The shell reads its view from the address, moves between chats in place
  when offline, and tells a newly installed worker which workspace it is in
  (`lib/up/flow/offline-shell.ts`).
- The profile, the workspaces and each workspace's people are remembered in
  local storage for a start with no network, and forgotten on sign-out
  (`lib/up/flow/remembered.ts`, `components/up/flow/use-remembered.ts`).
- A browser that already is a device opens as that device with no network
  and asks the server about itself when the network returns
  (`DeviceSession.confirm`).
- The panic wipe tells the worker to drop what it keeps and unregisters it,
  so nothing is written back after the wipe (the existing MS-11 browser test
  requires zero caches afterwards, and caught this).

**Departures from the contract and the design**

- README decision 3 says the offline shell never caches API answers. The
  worker does not. Three API answers (profile, workspaces, people) are kept
  in local storage by the page, beside the session token that can fetch
  them; the app cannot say whose chats it is showing without them.
- The design said the worker keeps the last copy of each shell route. It
  keeps one copy per workspace (the page at `/w/{workspace}`) and answers
  every address under it with that, so that no chat's address, which names
  another member, is written outside the sealed stores.
- Photos and files that were not already downloaded do not open offline, and
  nothing new is said about that on screen: the existing "Offline" state in
  the header is the only sign.
- With no network, people's names come from the remembered list; a person
  who joined since the last online start shows as the app shows any unknown
  member until the network returns.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-offline.test.ts` (35): the real
  worker file against a made-up browser: what install keeps and refuses (a
  file whose bytes differ from the list, a list that does not match its
  digest), cache-first answers with no network, one page copy per workspace
  with its policy header and nonce intact, no chat address in any cache key,
  the entry address, what is never touched (API edge, other origins,
  non-GET, the build list, data requests, sign-in), the native origins, the
  panic wipe's word, a new
  build deleting the old caches; the build stamp changing exactly when a
  served file does and the list still matching what is served; the address
  rules; what is remembered, forgotten, and never overruled.
- Unit, `device-session.test.ts` (6 more): opening offline as the same
  device, confirming later, revoked meanwhile, still unreachable, a server
  refusal staying a failure.
- Browser, `tests/web-console-next/e2e/offline.spec.ts` (Chromium locally):
  load, cut the network, reload at a chat's address and read it; open the
  entry address and the chat from the list; write a message, which is shown
  and not sent; restore the network and the server receives it once. The
  page-copy cache holds the workspace's address alone. No console error other
  than the failed requests themselves, so the kept page's policy held.

**Not verified**

- A deployed build's install from the real `/up-build.json`: the local test
  build publishes no list, so the browser test keeps files as the page loads
  them (one extra online visit). The list path is covered by the unit tests
  and is checked on stage after the merge.
- Safari and iOS Safari: the WebKit test projects block service workers, so
  no browser test runs the worker there.
- Firefox in a browser test. The first CI run failed there at the offline
  reload with `NS_ERROR_OFFLINE`: the harness's only way to remove the
  network is Firefox's "Work Offline" switch, and with it on Firefox refuses
  the navigation itself before the service worker is asked. That is that
  switch's behaviour, not what a device with no signal does, and the harness
  cannot fail a worker's own requests outside Chromium, so the browser test
  is skipped on Firefox with that reason in the file. Whether Firefox with
  no signal opens the app from the worker has therefore not been seen; the
  worker's logic is the same file the unit tests run.
- The native apps on a device: the worker is inert there by rule and by unit
  test; nobody has opened a build on a phone.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

**After the merges of FL-3, FL-4 and FL-5 (checked before FL-6 went up)**

- The runs on `main`: `b638528` (FL-3) 10 of 10 green, `a7753d0` (FL-4) 19
  of 19 green; `7ace96a` (FL-5, #101) still running, nothing red.
- Live, 2026-12-23 16:35 UTC: stage serves the build of `3860649` and prod
  the build of `7ace96a`; on each, 119 of 119 script chunks match
  `/up-build.json` and the edge's `/health` answers 200. Both carry FL-3
  ("Draft:") and FL-4 (the chat's search bar) in the bundle; prod also
  carries FL-5 (the divider and the button), and stage's deploy of it was
  still in progress. Looked at as bundles only: no account was signed in.

**Rebuilt on main before the pull request (GR-3's invite links)**

- A group invite opens the workspace with its token after the `#`, and a
  workspace invite opens `/join` the same way. The worker never handles
  `/join` (it is not one of the app's pages), and its cache keys are built
  from the workspace's path alone, so no token is kept. Writing the test for
  that found one gap: the "keep this page" message used the path it was
  given as text, so a path with a fragment would have become part of a key.
  The page only ever sends a bare pathname, but the worker now parses it and
  takes the pathname itself.
- With no network, a link with an invite still opens the app (from the
  workspace's kept page) and the join question is shown, since it is kept
  in the tab; answering "Join" says "Could not join the group. Check your
  connection and try again." `/join` itself, with no network, is the
  browser's own offline page.

**Fix after the merge: the worker never rejects (landed with FL-7 and FL-8)**

- Seen on another pull request's Firefox job: `A ServiceWorker intercepted
  the request and encountered an unexpected error` for an icon, at the
  line that answers a static file. The worker answered with a promise that
  could reject: when the network request failed or was dropped (the page
  moved on while the file was still loading), or when the cache could not
  be opened, read or written. Firefox reports that as an error of the page
  and, for a navigation, shows "Corrupted Content" where it should say
  there is no network.
- Now: a cache that cannot be used is an empty one; a file or page is
  handed on at once and kept in the background (`waitUntil`), so a slow
  cache write no longer holds a response back; and when the network fails
  with nothing kept the answer is a plain `504` with a sentence, never a
  rejection. Page requests the same.
- Covered in `flow-offline.test.ts` (cache `open`, `match` and `put` each
  failing; no network on top; a held cache write not delaying the answer).
  Not reproduced in Firefox itself: the offline browser test still does
  not run there.

**Precaution after the merge: the worker is hands-off in Firefox**

- In Firefox `sw.js` registers no fetch handler and keeps nothing (push and
  the badge stay). A precaution pending proof: an intermittent Firefox-only
  stall after a reload ("Opening your keys…", the crypto worker's script and
  module never delivered) could be neither pinned on the worker nor ruled
  out; see design §6. Firefox therefore does not open with no network.
  Covered in `flow-offline.test.ts`; not exercised in Firefox itself.

## FL-7: badges and sounds

**What shipped**

- The number of unread chats that are not muted, on the installed app's icon
  (Badging API on the web, `@capawesome/capacitor-badge` in the native apps)
  and in the tab's title: "(3) Up". The service worker puts a dot on the
  icon when a push arrives with the app not in front.
- A short sound (two tones made in the page, no file) and a vibration when
  a message arrives in a chat that is not the open one, with the app in
  front; never for a muted chat, for one's own message from another device,
  or for what was already unread at start; at most one in three seconds.
- Settings → Notifications → "New messages": a Sound switch and a Vibration
  switch, kept on this device, both on by default.
- New files: `lib/up/flow/badge.ts`, `lib/up/flow/alerts.ts`,
  `components/up/flow/outside-signals.tsx`,
  `components/up/flow/alert-settings.tsx`. `shell.tsx` mounts the first
  component; `settings.tsx` shows the second; `sw.js` gained the dot.
- A new dependency in `apps/mobile` and `apps/web-console-next`:
  `@capawesome/capacitor-badge@^9.0.0`. The Android and iOS projects' plugin
  lists were regenerated with `cap sync`.
- The fake server used by the browser tests now answers
  `GET …/push/config` (push not set up), which the Notifications page asks.

**Departures from the contract and the design**

- Mentions in a muted chat: built once AC-6 had landed. The sound comes
  once, with the mention that marks the chat; a second mention in the same
  still-unread muted chat is quiet, because the record keeps one mark.
- A missed call (CL-2 counts it as unread) makes the sound like a message.
  The ringing itself is the calls lane's; this is the mark left afterwards.
- The sound is synthesised rather than a file in the app, so that there is
  nothing to fetch and no media source to add to the policy.
- The design named `@capacitor/push-notifications`' badge call first; the
  plugin has none, so the badge plugin is used on both platforms.
- With the app not in front there is no sound from the page: the system's
  notification is the signal there.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-signals.test.ts` (28): the count
  (chats not messages, marked unread, muted and mute ended, empty chats),
  the title written and taken out, the icon set and cleared and a browser
  with no badge; when a change deserves a sound; over the real Messenger: a
  message elsewhere, in the open chat, from a linked device, in a muted chat
  beside one that is not, a muted group before and after a mention,
  reading, a receipt; the two switches; the tones;
  the real worker file on a push (dot and content-free notification, neither
  when the app is in front).
- Browser, `tests/web-console-next/e2e/signals.spec.ts` (Chromium locally),
  with the browser's badge, audio and vibration replaced by recorders: one
  unread chat gives "(1)" in the title, 1 on the icon, one sound and one
  vibration; a second message in the same chat is still "(1)"; opening the
  chat clears both; a message in the open chat does nothing; with Sound off a
  message counts and vibrates silently; the switch survives a reload; and a
  reload with one unread chat shows the count without sounding.

**Not verified**

- The sound as heard, and the vibration as felt: the tests record that they
  were asked for, in the right cases; nobody has listened on a device.
- The native badge on a phone: the plugin is compiled into both apps by CI,
  and nobody has looked at an icon.
- The installed web app's icon badge on a real desktop or Android install.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.

## FL-8: keyboard shortcuts

**What shipped**

- One registry of shortcuts (`lib/up/flow/shortcuts.ts`) and one listener
  (`components/up/flow/shortcuts.tsx`, mounted by the shell): search
  (`Ctrl/⌘ K`, `/`), search in this chat (`Ctrl/⌘ Shift F`), new chat
  (`Ctrl/⌘ Alt N`), next and previous chat (`Alt ↓`, `Alt ↑`), mute
  (`Ctrl/⌘ Shift M`), archive (`Ctrl/⌘ Shift E`), edit the last message
  (`↑` in an empty message box), the list (`?`), and `Esc`.
- The list, from the same registry, in a dialog on `?` and on a new page,
  Settings → Keyboard shortcuts, with ⌘ ⌥ ⇧ on Apple keyboards.
- `chat-list.tsx` answers search and new chat (a ref and two hook calls);
  `conversation.tsx` answers search-in-chat (one hook call) and marks the
  message box (one attribute).

**Departures from the contract and the design**

- `Esc` is listed but not handled by the listener: everything that opens
  already closes on it.
- `Alt ↓` / `Alt ↑` do not change chat while the focus is in a field with
  text in it, so that they keep moving the caret there.
- The Settings page is shown on phones too, where it is a list of keys for a
  keyboard the phone may not have.
- `Ctrl/⌘ Shift E` unarchives as well as archives, and the design said only
  "archive".

**Verified**

- Unit, `tests/web-console-next/src/up/flow-shortcuts.test.ts` (17): every
  shortcut answers to its keys with Ctrl and with ⌘; a bare key never fires
  in a field while a modified one does; `↑` only in the empty message box;
  Alt-arrows left to text; near-miss combinations fire nothing; nothing
  during composition; nothing the browser keeps; no two shortcuts share
  keys; what the list shows is what is listened for, for every entry; the
  key names on both keyboards; who answers, newest first, and passing on.
- Browser, `tests/web-console-next/e2e/shortcuts.spec.ts` (Chromium locally;
  skipped in the two phone projects): each shortcut pressed in the real app
  and its effect seen, `/` and `?` typed into the search and the message box
  as characters, mute asking and unmute not, `↑` with text in the box doing
  nothing, an edit made through it, archive and back, and the Settings page.

**Not verified**

- A real Apple keyboard: ⌘ is exercised in the unit tests and in the WebKit
  project (which reports a Mac), not on a Mac.
- Keyboards where `/` or `?` need AltGr or a dead key.
- A screen reader's reading of the list (each key group has a full label;
  nobody has listened).
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.
