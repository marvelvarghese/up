# up-groups (GR): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| GR-1: Group description and more than one admin | Built; in review | this one |
| GR-2: Groups where only admins post | Not started | |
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
