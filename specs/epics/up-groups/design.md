# up-groups (GR): design

What each task sends, what a device does when it arrives, what is stored,
what the screens are, and exactly what the server learns. Written with GR-1;
each later task sharpens its own section in its own pull request and records
every departure in `IMPLEMENTATION-STATUS.md`. The decisions the README took
are not argued again here.

Code lives in `apps/web-console-next/src/lib/up/groups/` (logic, no DOM) and
`src/components/up/groups/` (screens). The shared files (`messenger.ts`,
`wire.ts`, `message-store.ts`, `conversation.tsx`) only call into it, at the
points §1 names. Every sentence a screen shows is in
`lib/up/groups/strings.ts`, whole: a sentence with a name in it is a function
of the name, never pieces joined together, so the "reach" lane can translate
each one.

## 1. The rules every task follows

1. **The group's state is encrypted; the server holds members and roles.**
   Name, photo, description and settings travel in the `group-state` payload
   (`lib/up/wire.ts`), encrypted with the group's sender keys like a message.
   The server keeps who is in a group and who its admins are, as it did, and
   from GR-3 a join token. Nothing else.
2. **A state is whole.** Every `group-state` carries the whole state its
   sender holds (name, photo, description, settings), a revision one higher
   than the sender's, and at most one `event` saying what changed. A device
   takes the state if it may (rule 4) and its revision is not older than the
   one it holds. A field that is absent was not said: an older client's state
   has no `description` and leaves the description as it is.
3. **Additive on the wire.** A new field on `group-state` is ignored by a
   client that does not know it. A new `event.type` is dropped by such a
   client (`decodeGroupEvent` returns nothing): it applies the name and photo
   and shows no notice. New kinds are acked and ignored. The table in §2 says
   what an older client shows for each.
4. **Who may do what is checked by every receiving client** against the
   envelope's `senderUserId` (which the server sets from the session and the
   device) and the roles the server holds. The server cannot check anything
   inside the ciphertext. A change that fails the check is acked, changes
   nothing and shows nothing.
5. **Roles come from the server and from nowhere else** (§3.2). No message
   can make anyone an admin on any device.
6. **Notices are data.** "Asha made Ben an admin" is stored as
   `StoredMessage.groupEvent` (the event) and worded when drawn
   (`groups/notices.ts#groupNoticeLines`), for the member reading: their own
   name is "you", their own action "You …". No sentence is stored. From GR-1
   this holds for every group notice, the ones UP4 made included; a notice
   stored before GR-1 still has its sentence in `body` and is drawn from it.
   The chat list's preview is the one exception it always was: `last.preview`
   is a string worded when the message is stored, as for every other preview.
7. **Where the code is called from.**
   - `wire.ts`: `GroupEvent` includes `groups/wire.ts#GroupsEvent`;
     `decodeGroupEvent` asks `decodeGroupsEvent` before dropping a type; the
     `group-state` branch reads `description` with `decodeGroupDescription`.
   - `messenger.ts`: `messenger.groups` (a `GroupHost`: the store, the serial
     queue, emit, pump, the server's conversation routes); every state it
     sends spreads `stateExtras(conversation)`; on receive it calls
     `checkGroupEvent` before the state is applied and
     `receivedStateExtras` when it is; `conversationFromServer` keeps
     `keptGroupFields`; notices are built with `groupNoticeFields`.
   - `message-store.ts`: the optional fields below, and `previewOf` words a
     group notice through `groupNoticePreview`.
   - `conversation.tsx`: `<GroupDescriptionBanner>` under the header and
     `<GroupNoticeText>` inside the notice.

## 2. What travels

| Kind / field | Task | Shape | An older client shows |
|---|---|---|---|
| `group-state.description` | GR-1 | string, 0 to 512 code units; `""` is none; absent is "unchanged" | nothing; it keeps sending states without it, which change nothing |
| event `description_changed`, `description_removed` | GR-1 | no fields (the text is the state's) | no notice |
| event `admins_changed` | GR-1 | `promoted: string[]`, `demoted: string[]` (member ids, at most 100, not both empty) | no notice; its roles change at its next sync |
| event `member_left` (UP4's type, now sent) | GR-1 | no fields | "Ben left the group", as UP4 already drew it |
| `group-state.settings` | GR-2 | `{ send: "everyone" \| "admins", edit: "everyone" \| "admins" }`; absent is "unchanged" | nothing: an older client does not hold others to the settings (§4) |
| event `settings_changed` | GR-2 | `send?`, `edit?`: the values that changed | no notice |
| event `joined_by_link` | GR-3 | no fields | no notice; the new member appears at its next sync |
| `group-state` with no event | GR-3 | the state as it stands, at the revision it has (an admin's answer to a join) | the same name and photo again: no change, no notice |
| `text.statusReply` | GR-4 | `{ statusId, kind: "text" \| "image", excerpt, reaction?: true }` | the body: the reply's text, or the emoji |
| `status-skip` | GR-5 | `statusId`, `pad` (random characters that make it exactly as long as a `status-key`), `expiresAt` | nothing (acked and ignored); the item shows "Waiting for this update" until it expires |
| `own-sync` | GR-6 | `change`: `{ type: "status-audience", setting, updatedAt }` or `{ type: "broadcast-list", list }`, sent with `ownDevicesOnly` | nothing |

## 3. GR-1: description and more than one admin

### 3.1 The description

- **State.** `description` in the group state, at most 512 UTF-16 code units
  (`MAX_GROUP_DESCRIPTION_LENGTH`), trimmed by the sender. Stored as
  `ConversationRecord.groupDescription`.
- **Who.** A group admin (from GR-2: whoever the "edit" setting allows).
  `groups/state.ts#setGroupDescription` refuses anyone else on their own
  device; a state from a member who may not edit is ignored by every device,
  as for the name and photo.
- **Events.** `description_changed`, or `description_removed` when the text
  is cleared. Saving the same text sends nothing.
- **A member added later** gets it: the state sent with `members_added`
  carries it, like the name and the photo.
- **Screens.** Group info has a "Description" section under the name: the
  text, a pencil for those who may edit, "Add group description" when there
  is none (for those who may edit; hidden from everyone else). The editor is
  a dialog with a five-line field, the limit enforced by the field, and
  "N characters left".
- **Under the name on first open.** When a description reaches a device from
  someone else (or changes), the record gets `groupDescriptionUnseen`. The
  next time the member opens the chat, the description is drawn in a strip
  under the header (three lines at most, with a button to hide it) and the
  flag is cleared at once; the strip stays while that chat stays open. It is
  not shown again until the description changes. A member's own edit, and an
  edit made on another of their devices, never raises it.

### 3.2 Roles

- **The server's part.** `PUT /v1/organizations/{org}/conversations/{cnv}/roles`
  with `{ promote?: string[], demote?: string[] }`, by a current admin of the
  group; ids must be current members; `demote` may name the caller. A change
  that would leave the group without an admin is refused with
  `409 last_admin`, so the last admin names another in the same call
  (`{ promote: [next], demote: [me] }`). It answers the conversation as it
  is now. One audit event, `conversation.roles_changed`, with the ids whose
  role changed. No new table or column: `messaging_conversation_members.role`
  has been there since migration 201. The repository is
  `packages/db/src/messaging/roles.ts`, beside `conversations.ts`, which it
  does not touch.
- **Leaving stays as it was on the server.** `PUT …/members` with one's own
  id still works for a last admin, and the server still promotes the
  longest-standing member when no admin is left: that is the net under an
  older client, a deleted account and a member removed from the workspace
  (the security lane's HD-8 owns that code). The rule that the last admin
  names another before leaving is held by the client: it will not send the
  leave until the hand-over is done.
- **How a role change travels.** The device that made it takes the roles
  from the route's answer, then sends a `group-state` with
  `admins_changed`, listing only what the answer bears out (someone who was
  an admin already is not "made" one).
- **How it is verified** (`groups/roles.ts#checkGroupsEvent`). A device that
  receives `admins_changed` reads the server's copy of the conversation
  (`GET …/conversations/{cnv}`) and takes the roles from that. It then words
  the notice only as far as the server's list bears it out: the sender must
  be an admin there, or be in `demoted` and no longer an admin there (they
  stepped down, or handed over and left); `promoted` is cut to those who are
  admins there, `demoted` to those who are not; nothing left means no notice.
  If the server cannot be reached, the device keeps its own roles and shows
  the notice only if it already holds the sender as an admin; its roles
  follow at the next sync. So a plain member's claim to be an admin changes
  nothing and shows nothing anywhere, and an admin's claim to have done more
  than they did is cut down to what they did.
- **A limit, on purpose.** A member who is not and never was an admin can
  send `admins_changed` with themselves under `demoted`; devices would draw
  "Chiara is no longer an admin", which is true of the roles and false as
  news. No role changes. Recorded in the status file.
- **The description's events** are held to the same roles: if this device
  does not hold the sender as an admin it reads the server's copy once
  before deciding.
- **Screens.** In group info, each member's row has a menu (⋮) for admins:
  "Make group admin" or "Dismiss as admin", and "Remove from group". An
  admin's own row has "Stop being an admin". The only admin choosing that
  gets a dialog to pick who takes over.

### 3.3 Removing and leaving ask first

- "Remove from group" opens a confirmation naming the person and the group;
  Cancel is the default button.
- "Leave group" opens a confirmation. For the only admin of a group that has
  other members, it is a dialog that lists the members and will not go on
  until one is chosen.
- **Leaving is announced.** The leaving device first hands over if it must
  (`PUT …/roles`, then `admins_changed`), then sends a `group-state` with
  `member_left`, waits up to five seconds for the outbox to empty (the server
  takes nothing from someone who has left), and then calls the leave route.
  If the announcement could not be sent in that time the member leaves
  anyway; the others learn it at their next sync, as before.

### 3.4 What the server learns (GR-1)

That an admin changed which members of a group are admins, when, and who:
roles it already held and could already see change through the leave route.
Nothing of the description, which is ciphertext like the name.

## 4. GR-2: groups where only admins post

- **State.** `settings: { send, edit }`, each `"everyone"` or `"admins"`.
  A group without the field is `{ send: "everyone", edit: "admins" }`, which
  is how every group behaves today. Only an admin changes settings; a state
  from anyone else never changes them, whatever `edit` says. Event
  `settings_changed` carries the values that changed.
- **`edit`.** With `"everyone"`, any member's state may change the name,
  photo and description (never the settings). With `"admins"`, only an
  admin's. From GR-2 a notice is shown only for a change the device applied:
  until then a plain member's `renamed` event was drawn although the name was
  not taken.
- **`send: "admins"`.** A `text` (which is every message that says
  something: text, attachment, poll, location, contact, forward) from a
  member who is not an admin is acked and dropped by every device: not
  stored, not shown, not counted, no notification
  (`groups/receive.ts#checkPost`). So is an `edit`, which would otherwise
  rewrite a message sent before the group was closed into a new one. Before
  dropping, a device that does not hold the sender as an admin reads the
  server's copy of the conversation, at most once a minute per conversation,
  in case its roles are behind. Reactions, poll votes, receipts, deleting
  one's own earlier messages, and `member_left` stay open to everyone: they
  are not posts. The sender's own client closes the composer and says why
  ("Only admins can send messages"), refuses in `sendText` too, and leaves
  the group out of the forward dialog.
- **Every event is held to a rule** (`groups/receive.ts#checkGroupState`):
  `renamed`, `photo_changed`, `photo_removed` and the description's events
  need a sender who may edit; `created`, `members_added`, `members_removed`
  and `settings_changed` an admin; `member_left` is anyone's to say of
  themselves; `admins_changed` is §3.2. An event that fails is not drawn and
  nothing follows from it.
- **Is it also enforced by the server? No, and this is why.** The server
  knows who is an admin, so it could refuse a non-admin's `POST …/messages`
  in a group with a flag set. But it cannot tell a post from the other things
  the same member's device must keep sending through that route as opaque
  ciphertext: receipts, reactions, poll votes, its sender-key distribution,
  its own leaving. Refusing everything breaks those. Refusing only what the
  client labels as a post would rest on a label a modified client simply
  leaves off, so it stops nobody the receiving clients do not already stop,
  and it would have the server learn, per envelope, whether it is a post, and
  per conversation, the setting. The check that cannot be skipped is the one
  every recipient makes, against roles the server vouches for; that is where
  it is.
- **What the server learns:** nothing. No flag, no column, no route.
- **Limits.** A modified client's refused post still reaches the devices
  (and is dropped there), and may cause a content-free push. A device takes
  an admin's dismissal from the `admins_changed` event or its next sync; if
  it has had neither, it still takes that member's posts as an admin's. A
  message a member had queued before the group was closed is dropped by the
  others, while the sender's own copy shows it as sent. A client older than
  GR-2 holds nobody to the settings.

## 5. GR-3: join by link or QR code

- **The link.** `https://<app>/w/<workspace>#g=<conversation>&t=<token>&n=<name>`
  (`groups/invite.ts`). `g` is the conversation's 32 hex characters; `t` is
  16 random bytes the server made, as 22 base64url characters; `n` is the
  group's name as the admin's device held it when it drew the link.
  Everything after `#` stays in the browser: the server never sees the name,
  and the token is in no URL the edge logs. The QR code is the same link;
  the encoder takes 213 bytes, so for the QR alone a long name is cut, whole
  characters at a time, with "…".
- **Table** `messaging_conversation_invites` (migration 380):
  `conversation_id` (primary key), `org_id`, `token`, `created_by`,
  `created_at`. One live link per group. The token is stored as it is,
  because any admin's device must be able to draw the link, and because it
  grants nothing the server could not already do (it decides who is a
  member). A row goes when an admin turns the link off, with the
  conversation, and when the admin who made it deletes their account (the
  group's admins make a new one).
- **Routes**, all behind the Worker's usual gate (an active member of the
  workspace):
  `GET …/conversations/{cnv}/invite` (an admin reads the link's token;
  `invite: null` when there is none);
  `PUT …/conversations/{cnv}/invite` (an admin makes one, or resets it: the
  server makes a new token, and the old one stops working in the same
  statement); `DELETE` (an admin turns the link off);
  `POST …/conversations/{cnv}/join` `{ token }` (any member of the
  workspace: added as a plain member if the token is the live one and the
  group is not full; a wrong token, a group without a link, a group in
  another workspace and an id that names nothing are the same 404; already a
  member is a 200). Someone who is not a member of the workspace gets the
  gate's 404 before any of that. Audit: `conversation.invite_changed`
  (`reset` or `removed`) and `conversation.member_added` with
  `via: "invite_link"`.
- **Opening a link.** The workspace layout puts the fragment aside in the
  tab's sessionStorage as it first renders, before anything can send the
  visitor to sign in, and the fragment is taken off the address bar. Once
  the person is signed in and their device is ready, a dialog asks "Join
  “Harbour Crew”?" with Join group and Not now. Someone who is not in that
  workspace sees the shell's "This workspace isn't yours to open" instead and
  is never asked. A link pasted into a tab already on the workspace only
  changes the fragment; the dialog listens for that.
- **Joining** (`joinGroupByLink`). The device calls the join route, stores
  the conversation with the link's name standing in, and sends a
  `group-state` with `joined_by_link`. Nobody takes a state that comes with
  `joined_by_link` or `member_left`, whatever the group's settings: someone
  arriving or going says nothing about the group.
- **Telling the group.** A device that receives `joined_by_link` reads the
  server's copy of the conversation. If the sender is a member there it
  draws "Chiara joined with the invite link" and learns the new member's
  devices. An admin's device then answers with the group's state as it
  stands (no event, same revision): the first admin by id at once, any other
  after 1.5 to 3 seconds and only if it has not seen an admin's answer since.
  That gives the newcomer the real name, photo, description and settings.
- **What the server learns:** that a group has an invite link, which admin
  made it and when, and that a member joined with it (it already sees every
  membership change). Not the group's name.
- **Limits.** Someone who was removed can come back with a link that has not
  been reset: removing someone for good means resetting the link. Until an
  admin's device is online to answer, a newcomer sees the name the link
  carried. The name in a link is whatever its sharer's link says: someone
  passing a link on can change it; the group's real name shows after joining.

## 6. GR-4: answer a Status

- A reply is a `text` in the direct conversation with the poster, with
  `statusReply: { statusId, kind, excerpt }` (the Status's text or caption,
  cut to 160 code units; empty for a picture without one). A quick reaction
  is the same with the emoji as the body and `reaction: true`. The bubble
  draws the quote as "Status" with the excerpt. An older client shows the
  body.
- The poster's device, on a `statusReply` with `reaction` for one of its own
  live items, from someone else, in a direct chat, also records the emoji
  against that viewer in the item's viewer list (a newer one replaces it).
  Nothing is recorded for an item that has expired or is not its own. Each
  of the poster's devices gets the message, so each records it.
- **Screens.** Under someone else's Status: six quick reactions and a reply
  field; the viewer's clock holds while the member writes. The poster's
  "Viewed by" sheet shows the emoji beside the person.
- **What the server learns:** nothing new: a direct message.

## 7. GR-5: choose who sees a Status

- **The setting**: everyone, everyone except some people, or only some
  people. It is for what the member posts from then on; an item already
  posted keeps the audience it went to. It is kept on the device, sealed, in
  a new `settings` object store of the message database (IndexedDB version
  4; the upgrade only adds the store, so an older database opens with its
  records as they were).
- **One function decides the audience**, for this lane and for the safety
  lane's block list (SF-1):
  `lib/up/groups/status-audience.ts#statusAudience({ members, selfId, setting, blocked })`
  returns the member ids that get the key. A blocked person is never in it,
  whatever the setting says. The Status provider is its one caller
  (`components/up/status-provider.tsx`), and passes
  `messenger.blockedPeople()`. A blocked person is sent nothing at all, not
  even a skip: the server holds the block itself (SF-1), so there is nothing
  about it to hide there.
- **Sending.** The members in the audience get the `status-key`; every other
  member gets a `status-skip` for the same item, through the same direct
  conversations: `{ statusId, pad, expiresAt }`, where `pad` is random
  characters that make the payload exactly as long as the key's
  (`statusSkipFor`). So the server, which sees one envelope of one length go
  to every member either way, cannot tell who was chosen.
- **Receiving a skip.** The device keeps a record for the item with no key
  and `skipped`, and leaves the item off the Status tab: no row, no ring, no
  dot, no "waiting". It forgets the record when the item expires. A skip
  counts only from the item's author: one from anyone else hides nothing,
  and does not stand in the way of the author's key.
- **What a left-out member cannot do:** open the item. They can fetch its
  ciphertext (the server's list is the same for every member), but no key
  for it ever reached their device (a test shows both).
- **What the server learns:** nothing new. What a left-out member can learn,
  with a modified client: that an item exists that they were not given;
  hiding it is their own client's courtesy.
- **Limits.** Until GR-6 the choice is per device; from GR-6 a change is
  sent to the member's other devices (§8). If nobody is in the audience, the poster's other
  devices get no key either (a key reaches them with a send to someone
  else). A member whose client is older than GR-5 ignores the skip and sees
  "Waiting for this update" for an item they were left out of.

## 8. GR-6: broadcast lists

- **A list** is an id (made by the device that creates it), a name (up to
  80 characters) and up to 100 member ids (`groups/broadcast.ts`). All the
  member's lists are one sealed record in the device's `settings` store
  (GR-5's store: no new store, no version step). What the device sent to a
  list is another record there, per list, of up to 200 messages.
- **Sending** to a list queues one ordinary `text` per person in that
  person's direct conversation (opened if need be), each with its own id.
  Nothing in it says it came from a list: a recipient's device gets exactly
  what a direct message is. Someone it cannot be sent to (they left the
  workspace) is skipped and counted. The sending device keeps the message
  once under the list, with the ids of its copies, so the list's own thread
  shows what was sent and to how many. Replies come back in each direct
  chat. Text only in this version.
- **The member's other devices** learn lists through `own-sync`
  (`groups/own-sync.ts`): `{ kind: "own-sync", change }` with
  `{ type: "broadcast-list", list }` (a deleted list travels as a marker) or
  `{ type: "status-audience", setting, updatedAt }` (GR-5's choice, which
  from GR-6 is shared too). It is sent with `ownDevicesOnly`, so the server
  holds it to the member's own other devices and wakes nobody, in whichever
  conversation the member was last active in (the route needs one; the
  choice says nothing about the note). A device applies a note only from
  its own member and only if it is newer than what it holds; a deleted
  list's marker stays so an older copy does not bring it back. A member
  with one device, or with no conversation yet, sends nothing. A note the
  server keeps refusing is dropped after six tries, like a chat note.
- **Screens.** The chat list's menu has "Broadcast lists": the lists, "New
  list" (a name and a people picker), and a list's own view with its
  recipients, what was sent from this device, a message field, edit and
  delete (which asks).
- **What the server learns:** that a member sent direct messages to several
  people close together, and that one of their devices sent a note to their
  others. Not that there is a list, its name or who is on it.
- **What a recipient learns:** nothing. They see a direct message.
- **Limits.** What was sent to a list shows only on the device that sent it
  (the copies themselves are on every device, in each chat). A list made on
  a device before it had any conversation reaches the member's other
  devices only when it is next changed. A client older than GR-6 ignores
  the notes.
