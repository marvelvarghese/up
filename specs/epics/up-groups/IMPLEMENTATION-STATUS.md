# up-groups (GR): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| GR-1: Group description and more than one admin | Merged 2026-12-23 (`b25b21b`) | #91 |
| GR-2: Groups where only admins post | Merged 2026-12-23 (`3e3de68`) | #103 |
| GR-3: Join a group by link or QR code | Merged 2026-12-23 (`346e7fe`) | #106 |
| GR-4: Answer a Status | Merged 2026-12-23 (`7a792ae`) | #113 |
| GR-5: Choose who sees your Status | Merged 2026-12-23 (`7a792ae`) | #113 |
| GR-6: Broadcast lists | Merged 2026-12-23 (`7a792ae`) | #113 |

## GR-1: group description and more than one admin

**What shipped**

- **`design.md`** for the whole epic: the group-state fields and events and
  what an older client shows, roles, the "admins only" rule and why it is
  the clients' to enforce, the invite link, Status replies and audience
  (`statusAudience`, the one function the safety lane's block list calls
  too), broadcast lists, and what the server learns in each.
- **Description.** `group-state.description` (0 to 512 code units; absent
  means unchanged), events `description_changed` / `description_removed`,
  `ConversationRecord.groupDescription`. Group info shows it under the name;
  admins write it in a dialog with a counter. It is drawn in a strip under
  the conversation's header the first time a member opens the chat after it
  is new to them (`groupDescriptionUnseen`), and not again until it changes.
  A member added later gets it with the state that adds them.
- **Roles.** A new route, `PUT …/conversations/{cnv}/roles`
  `{ promote, demote }` (messaging-worker `handlers/roles.ts`, repository
  `packages/db/src/messaging/roles.ts`, SDK `updateConversationRoles`, the
  edge's route table, the authorization table). `409 last_admin` when no
  admin would be left; audit event `conversation.roles_changed`. No
  migration: the role column is from migration 201. Clients tell each other
  with the `admins_changed` event and take roles only from the server
  (`groups/roles.ts#checkGroupsEvent`): a receiving device reads
  `GET …/conversations/{cnv}` and words the notice as far as that bears it
  out.
- **Group info.** Each member's row has a menu for admins: make or dismiss
  an admin, remove from group; an admin's own row: stop being an admin. The
  only admin picks who takes over before stepping down or leaving.
- **Confirmations.** "Remove from group" and "Leave group" ask first. The
  security lane's HD-10 planned the same two; it had not merged when this
  was built, so they are here (`components/up/groups/member-actions.tsx`).
- **Leaving is announced.** UP4 defined `member_left` and drew it, but no
  client sent it. The leaving device now sends it (and the hand-over) before
  it calls the leave route, waiting up to five seconds for the send.
- **Notices are data.** Every group notice is stored as
  `StoredMessage.groupEvent` and worded when drawn, for the reader
  (`groups/notices.ts`, sentences in `groups/strings.ts`).
  `Messenger.formatGroupEvent` is gone. Notices stored before this keep
  their `body` and are drawn from it.

**Departures from the contract and the plan**

- "The last admin cannot leave … without naming another" is held by the
  client (it hands over first). The server still lets a last admin leave
  through `PUT …/members` and promotes the longest-standing member, because
  that route is also what an older client, a deleted account and a removal
  from the workspace go through (HD-8's ground). Stepping down IS refused by
  the server (`409 last_admin`).
- Names in a notice are joined by `Intl.ListFormat` ("Ben, Chiara, and
  Dave"), where UP4 wrote "Ben, Chiara, Dave".
- The chat list's preview of a notice is still a stored string, worded when
  the notice is stored, like every other preview (`LastMessage.preview`).
  Translating previews is the reach lane's, for all kinds at once.

**Known limits**

- A member who never was an admin can send `admins_changed` naming
  themselves under `demoted`; devices draw "… is no longer an admin". No
  role changes anywhere.
- A plain member's `renamed` / `photo_changed` event is still drawn as a
  notice although the name and photo are not taken (as since UP4). GR-2
  closes it, with the "who can edit" setting.
- A device that was offline and already synced the new roles before the
  `admins_changed` envelope arrives still shows the notice (it is checked
  against the server, not against what the device held before), but if the
  server cannot be reached at that moment a step-down's notice is dropped.
- Pressing a member's menu button within about a tenth of a second of
  choosing an item in it closes the menu again (the menu is still animating
  out). The browser test waits for the menu to be gone.

**Verified**

- `tests/messaging-worker/src/roles.test.ts` (12 tests): promote, demote,
  step down, hand over, two admins stepping down at once (one is refused),
  no-ops, non-members, validation, 404 outside the group or workspace, the
  audit event, and the older client's leave.
- `tests/web-console-next/src/up/groups-admins.test.ts` (16 tests): the wire
  formats and their limits, an older client's state, the description
  reaching everyone and a later member, a modified client's description and
  role claims changing and showing nothing, a notice cut down to what the
  server bears out, the last admin's hand-over on stepping down and leaving,
  every notice's wording.
- `tests/web-console-next/e2e/groups-admins.spec.ts`: three browser contexts
  with the real crypto module: description (editor, counter, strip under the
  name, group info), hand-over, make and dismiss an admin, both
  confirmations with Cancel and with Confirm, "left the group" reaching the
  others. Run ten times in a row on Chromium, and on mobile Chrome.
- The whole unit suite of the console and of messaging-worker, api-edge's
  route table, `no-plaintext`, and the console's Playwright suite on
  Chromium.

**Not verified**

- Firefox and WebKit: this session has only Chromium; CI runs them.
- The `orun` CLI is not installed in these sessions: `orun validate` and
  `orun plan` were not run.
- Live on stage: recorded with GR-2.

**After the merge (2026-12-23, #91 merged as `b25b21b`)**

- All 36 checks were green on the pull request's head before the last
  merge of main (five browser engines, the unit tests, both native builds).
- The run on `main` for the merge commit was still queued on the shared
  runners when GR-2 was pushed, so GR-1 was not on stage yet: stage's app
  and API answered 200, with the build from before. The live look at GR-1
  is owed and is recorded with GR-3.

**Fixed forward with GR-2: the member count after someone leaves**

- GR-1's browser test failed once on mobile Safari in CI: Ben saw "Asha
  left the group" and group info still said "2 members". The cause is in
  GR-1, not the test. A leaving device announces before it calls the leave
  route, and a device that receives the notice synced at once, which could
  be before the server had taken the leaver off its list; nothing looked
  again. Now the receiving device reads the server's copy of the
  conversation again after 1.5, 4 and 10 seconds until the leaver is gone
  (`groups/roles.ts#confirmMemberLeft`). A unit test holds the server's
  list back and shows the count following.

**Looked at on stage (2026-12-23, recorded with GR-3)**

- All 32 checks of `main`'s run for `b25b21b` passed, the deploy lanes
  included. Without signing in: stage's edge answers `PUT
  …/conversations/{cnv}/roles` with 401 and a `GET` there with 405, where a
  path it does not know is 404; the console's `/login` answers 200. Nothing
  further was looked at: that needs a signed-in test account, and this
  session has none of their sign-in codes.

## GR-2: groups where only admins post

**What shipped**

- **Settings in the encrypted group state.** `group-state.settings`
  `{ send, edit }`, each `"everyone"` or `"admins"`; a group without them is
  everyone sends, admins edit, as before. Event `settings_changed` with the
  values that changed. `ConversationRecord.groupSettings`. A member added
  later gets them with the state that adds them. No route, table or column:
  the server learns nothing (`design.md` §4 says why the server cannot
  enforce this).
- **Every device holds every member to them** (`lib/up/groups/receive.ts`).
  A `text` or an `edit` from a member who may not post is acked and
  dropped. A state is taken whole from an admin, name, photo and
  description only from a member where everyone may edit, and not at all
  otherwise. Settings are only ever taken from an admin's state. Before
  refusing for want of a role a device reads the server's copy of the
  conversation, at most once a minute per conversation.
- **Notices only for what holds.** Each event type has a rule; one that
  fails is not drawn. This closes the gap GR-1 recorded: a plain member's
  `renamed` used to be drawn although the name was not taken.
- **Screens.** Group info has "Group settings": two choices for admins, the
  chosen values as text for everyone else. The composer of a closed group is
  off and its field reads "Only admins can send messages". The pencil for
  the name, the camera for the photo and the description's editor follow
  "who can edit". The forward dialog leaves out a group this member cannot
  post to.

**Departures**

- An `edit` from a member who may not post is refused as well as a `text`
  (the README speaks of messages): otherwise an old message could be
  rewritten into an announcement.

**Known limits**

- As `design.md` §4 lists: a refused post still travels and may cause a
  content-free push; a device that has heard of a dismissal neither from the
  event nor from a sync still takes that member's posts; a message queued
  before the group closed shows as sent on its sender's device only; a
  client older than GR-2 holds nobody to the settings.

**Verified**

- `tests/web-console-next/src/up/groups-settings.test.ts` (9 tests): the
  wire format; a modified client's post dropped by every device (not stored,
  unread and preview unchanged, envelope acked); reactions still taken and
  an edit refused; a new admin and "everyone" opening it again; stale roles
  settled by one read of the server and a flood not asking again; a member's
  settings claim changing and showing nothing; "everyone may edit" taking a
  member's name and description and never their settings.
- `tests/web-console-next/e2e/groups-settings.spec.ts`: three browser
  contexts: the closed composer and its explanation, the setting shown to a
  member who cannot change it, an admin's message arriving, a member
  renaming once everyone may edit, the group opening again, and the fake
  server holding no setting.

**Not verified**

- Firefox and WebKit locally (CI runs them); `orun validate` / `orun plan`
  (the CLI is not installed in these sessions).

**Fixed forward with GR-3: a unit test that failed about one run in six**

- "GR-2 who can edit the name, photo and description" failed now and then
  on `main`. It was the test, not the product. Ben renames the group and
  writes a description back to back; the in-process fake server stamped
  both envelopes with the same millisecond; a thread orders by that stamp
  and then by the message's random id, so "the last notice" was either of
  the two. No timer and no await was involved, and the state itself was
  always right (the name and the description are asserted before it). The
  real server stamps each request as it arrives, and one device's two sends
  are two requests one after the other.
- The fake server in the group tests now has a clock that never gives the
  same time twice (`server.now = () => new Date(tick())`, as the actions
  lane's tests have), in `groups-settings`, `groups-admins` and
  `groups-invite`. The one assertion in `groups-admins` that had been
  written to accept either order for this reason asserts the order again.
- Run 50 times with every core busy: see GR-3's "Verified".
- A live look at GR-2 on stage: `main`'s run for `3e3de68` was still going
  when this was written; recorded with GR-4.

## GR-3: join a group by link or QR code

**What shipped**

- **Migration 380** `messaging_conversation_invites`: a group's id, its
  workspace, a random token, the admin who made it and when. In the
  retention page, the privacy policy's list, the `no-plaintext` table list
  and account deletion.
- **Routes** `GET`/`PUT`/`DELETE …/conversations/{cnv}/invite` (an admin)
  and `POST …/conversations/{cnv}/join` (any member of the workspace), in
  the edge's route table, the authorization table, the SDK and the Worker's
  docs. Everything wrong with a link is one 404.
- **The link** `…/w/<workspace>#g=…&t=…&n=<name>` and its QR code, in group
  info for admins: create, copy, show the QR, reset (asks first), turn off
  (asks first).
- **Opening it.** The fragment is put aside before sign-in can redirect,
  and taken off the address bar; a dialog shows the group's name and joins.
- **Telling the group.** `joined_by_link`, checked against the server's
  member list by every device; an admin's device answers with the group's
  state so the newcomer has the real name, photo, description and settings.

- **A Worker that is live before its migration.** Deploy lanes are not
  ordered against `db-migrate`. Only the four new routes and account
  deletion touch `messaging_conversation_invites`; send, the conversation
  list, the member routes, the retention sweep and the cron do not. Account
  deletion is the one existing path, so it deletes the member's links in a
  statement of its own after its batch and carries on if the table is not
  there yet. Until the migration has applied the new routes fail and
  nothing else does.

**Departures from design.md as first written (GR-1)**

- The link's address is the workspace's own (`/w/<workspace>#g=…`), not a
  `/join/` page: the shell already draws from the URL, and a fragment on an
  existing page needs no new route.
- The token is 16 random bytes (22 characters), not 32, so that the link and
  a name fit the QR encoder's 213 bytes. For the QR alone a long name is cut.
- `GET …/invite` answers `invite: null` for a group without a link, not 404:
  most groups have none, and a 404 on opening group info read as an error.
- An admin's device answers a join in a fixed order (first admin by id at
  once) and not after a random delay for all.

**Known limits**

- As `design.md` §5 lists: a removed member can come back with a link that
  was not reset; the newcomer sees the link's name until an admin's device
  answers; the name in a link can be changed by whoever passes it on.
- "Anyone else is refused" is tested at the Worker (a stranger, a member
  removed from the workspace, another workspace). In a browser, someone not
  in the workspace sees the shell's "This workspace isn't yours to open";
  the fake workspace of the browser tests has no such person.

**Verified**

- `tests/messaging-worker/src/invites.test.ts` (12 tests): make, read,
  reset, turn off; who may; joining, joining twice, coming back; every wrong
  link the same 404; strangers and other workspaces refused; the member
  limit; the audit entries; account deletion, and account deletion with the
  table dropped.
- `tests/web-console-next/src/up/groups-invite.test.ts` (10 tests): the
  link's format and what a server would see of it; fitting the QR; the
  stash; a join reaching everyone, the newcomer's stand-in name taken by
  nobody and replaced by the admin's answer, messages flowing both ways; a
  reset or removed link refused; a modified client's state with "joined"
  taken by nobody.
- `groups-settings`, `groups-admins` and `groups-invite` together, 50 times
  over with eight busy loops on four cores: 50 of 50 green (before the
  clock: 2 of 12 and 2 of 14 red).
- `tests/web-console-next/e2e/groups-invite.spec.ts`: three browser
  contexts: create the link, the QR, a member opening it in a browser that
  is not set up yet, the name in the dialog, joining, the notices, a reset,
  the old link refused, the new one working.

**Not verified**

- Scanning the QR with a phone's camera (no phone here). The encoder is the
  one the device-link screen already uses, and the link stays within its
  byte limit (tested).
- Firefox and WebKit locally; `orun validate` / `orun plan`.

**After the merge (2026-12-23, #106 merged as `346e7fe`; recorded with GR-4)**

- On the pull request every check was green except the five browser jobs,
  each red on one test of another lane, `e2e/actions-star.spec.ts:17`,
  which failed between 16:00 and 16:59 UTC whatever the change (fixed on
  `main` by AC-8). They were not run again.
- GR-2 on stage: `main`'s run for `3e3de68` is 15 of 15 green. Without
  signing in, the console that stage serves carries GR-2's sentences ("…
  only admins can send messages") and GR-1's events in its scripts.
- GR-3 on stage and prod: `main`'s run for `346e7fe` is 36 of 36 green,
  with migration 380 applied on stage and prod and the messaging Worker and
  the edge deployed to both. Without signing in, on both: `GET`, `PUT` and
  `DELETE …/invite` and `POST …/join` answer 401, `GET …/join` 405, a path
  the edge does not know 404. Making a link and joining with it on stage
  needs a signed-in test account and was not done.

## GR-4: answer a Status

**What shipped**

- **`text.statusReply`** `{ statusId, kind, excerpt, reaction? }`
  (`lib/up/groups/status-reply.ts`), read and copied through the text
  extras the actions lane made (`actions/wire.ts`: three lines call in). A
  client older than GR-4 shows the body.
- **The viewer** of someone else's Status has six quick reactions and a
  reply field under the item (`components/up/groups/status-answer.tsx`).
  Either is sent as a message in the direct chat with the poster (opened if
  need be). The clock holds while the member writes. A toast says it went.
- **In the chat** the bubble carries a quote: "Status" on the answerer's
  side, "Your status" on the poster's, with the item's text or caption (or
  "Photo").
- **The poster's viewer list** shows the emoji beside whoever reacted
  (`StatusRecord.viewers[].reaction`); a newer reaction replaces the older.
  A reaction from someone who had not been recorded as a viewer adds them.
  Every device of the poster records it, since each gets the message.
- **The server learns nothing new**: no route, table or field.

**Departures**

- None from `design.md` §6.

**Known limits**

- The quote does not open the Status (it may have expired; nothing marks
  that either).
- A written reply is not marked on the viewer list, only a reaction is.
- A reaction is a message: it notifies the poster and counts as unread, as
  on WhatsApp.

**Verified**

- `tests/web-console-next/src/up/groups-status-reply.test.ts` (7 tests): the
  wire format and malformed ones; what is quoted; a reply arriving in the
  direct chat on both sides, as an ordinary unread message; reactions on the
  poster's viewer list on both her devices, replaced by a newer one; the
  rule for when a reaction is recorded.
- `tests/web-console-next/e2e/status-reply.spec.ts`: two browser contexts
  (a desktop and a phone): reply and react from the viewer, both bubbles
  with their quote on each side, the emoji on the viewer list, the fake
  server holding no reply text. Three runs in a row on Chromium.
- On `main` at `346e7fe`, before the last rebase: typecheck, lint, the unit
  suites, and the whole browser suite on Chromium and mobile-chrome (180
  passed, none failed).

**Not verified**

- On the pushed head (`main` at `d431cef`) only typecheck was run locally,
  by the programme's rule since 18:31 UTC; CI runs the rest.
- Firefox and WebKit locally; `orun validate` / `orun plan`.

## GR-5: choose who sees your Status

**What shipped**

- **`statusAudience`** (`lib/up/groups/status-audience.ts`): the one
  function that decides who gets a Status key, from the workspace's members,
  the member's choice and a `blocked` list. The Status provider passes the
  safety lane's `messenger.blockedPeople()` (SF-1), so there is one place a
  blocked person is left out. A blocked person is sent nothing at all, not
  even a skip, as SF-1's own test requires.
- **Status privacy** under "My status": everyone, everyone except…, only
  share with…, with a people picker and a count. "Only" with nobody cannot
  be saved.
- **Remembered** in a new sealed `settings` object store of the device's
  message database. IndexedDB version 3 → 4; the upgrade only adds the
  store. **Another lane that adds a store must raise the version again**
  (the comment at `VERSION` in `message-backend.ts` says so): a database
  already at 4 is never upgraded to 4.
- **Keys only to the audience.** `Messenger.shareStatus(record, audience,
  skipped)` sends the key to the audience and a `status-skip` of exactly the
  same length to everyone else. A device that gets a skip keeps a keyless
  record and leaves the item off its Status tab.
- **The server learns nothing new**: no route, table or field; one envelope
  of one length to every member, as before.

**Departures**

- The choice is not sent to the member's other devices yet (`design.md` §7
  first said it would be, with an `own-sync` note). It is per device until
  GR-6 builds that note.

**Known limits**

- As `design.md` §7 lists. Also, not new with GR-5: a member can send
  another member a `status-key` with a made-up key for someone else's item
  before the real one arrives, and that device then cannot open the item.
  GR-5 made sure a forged *skip* cannot do the same; the key case needs the
  device to know an item's author before it takes a key, which is a change
  to UP7's receive path left for the security lane to weigh.

**Verified**

- `tests/web-console-next/src/up/groups-status-audience.test.ts` (12
  tests): the audience for each choice, with blocked, departed and repeated
  ids; the choice sealed at rest and read back on reopening; a store without
  settings; the skip the same length as the key and carrying nothing of it;
  a post to "only Ben" with real Status encryption: Ben and the poster's
  other device open it, Chiara's device has no key, fetches the ciphertext
  and cannot open it, nothing sent to her device contains the key, and the
  server saw envelopes of the same length to both; a blocked person left
  out; a forged skip hiding nothing and not blocking the key.
- `tests/web-console-next/e2e/status-audience.spec.ts`: three browser
  contexts; Asha's browser starts with a version 3 database, which the app
  opens and upgrades; the three choices, the choice surviving a reload, an
  update to Ben only (Ben opens it; Chiara sees no row, ring or dot), then
  everyone again.

**Not verified**

- GR-4, GR-5 and GR-6 went up as one pull request, a commit each (the
  owner's ask, to finish sooner). Each was verified on its own commit on
  `main` at `346e7fe` (typecheck, lint, the unit suites, the whole browser
  suite on Chromium and mobile-chrome: 182 passed for GR-5, 184 for GR-6,
  none failed); on the pushed head only typecheck was run locally.
- Firefox and WebKit locally; `orun validate` / `orun plan`.

## GR-6: broadcast lists

**What shipped**

- **Lists on the device** (`lib/up/groups/broadcast.ts`): made, renamed,
  changed and deleted in the sealed `settings` store GR-5 added. No server
  route, table or field.
- **One message to a list** is a separate ordinary direct message to each
  person. The sending device keeps it once under the list with the ids of
  its copies.
- **`own-sync`** (`lib/up/groups/own-sync.ts`): a note to the member's own
  other devices, sent with `ownDevicesOnly`, that carries a list (or its
  deletion) and, from this task, the Status audience of GR-5. The actions
  lane's `isOwnDevicesKind` names it (one line), so the send, the retry
  limit and the device-list handling are the ones AC-4's stars use.
- **Screens.** "Broadcast lists" in the chat list's menu
  (`components/up/groups/broadcast-lists.tsx`).

**Departures**

- No new object store: lists live in GR-5's `settings` store.
- The note rides in the member's most recently active conversation, since
  the own-devices send needs a conversation.

**Known limits**

- As `design.md` §8 lists: text only; the record of what was sent is on the
  sending device only; a list made before the device has any conversation
  is not synced until it is next changed.

**Verified**

- `tests/web-console-next/src/up/groups-broadcast.test.ts` (8 tests): a
  list sealed at rest and read back on reopening; the limits; a send
  arriving in each person's direct chat with exactly the fields of a direct
  message, on the wire and in the store, naming neither the list nor the
  other recipient; someone who left skipped and counted; a list, a change
  and a deletion reaching the member's other device with `ownDevicesOnly`
  and nobody else; newer-wins and a deletion that stays deleted; a note
  from another member acked and ignored; the Status audience carried both
  ways between a member's devices.
- `tests/web-console-next/e2e/broadcast.spec.ts`: three browser contexts:
  make a list, send to it, the message in Ben's and Chiara's own chats with
  Asha, nothing on Ben's screen naming Chiara or the list, a reply reaching
  Asha alone, the list surviving a reload, deleting it.

**Not verified**

- GR-4, GR-5 and GR-6 went up as one pull request, a commit each (the
  owner's ask, to finish sooner). Each was verified on its own commit on
  `main` at `346e7fe` (typecheck, lint, the unit suites, the whole browser
  suite on Chromium and mobile-chrome: 182 passed for GR-5, 184 for GR-6,
  none failed); on the pushed head only typecheck was run locally.
- Firefox and WebKit locally; `orun validate` / `orun plan`.

