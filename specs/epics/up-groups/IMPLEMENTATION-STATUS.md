# up-groups (GR): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| GR-1: Group description and more than one admin | Merged 2026-12-23 (`b25b21b`) | #91 |
| GR-2: Groups where only admins post | Built; in review | this one |
| GR-3: Join a group by link or QR code | Not started | |
| GR-4: Answer a Status | Not started | |
| GR-5: Choose who sees your Status | Not started | |
| GR-6: Broadcast lists | Not started | |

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

