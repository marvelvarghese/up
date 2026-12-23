# up-safety (SF): design

How the five tasks are built: what each screen offers, what travels, what the
server learns and where things are kept. Written with SF-1, which is built as
described; sections 2 to 5 are the plan for SF-2 to SF-5, and a task that
departs from it says so in `IMPLEMENTATION-STATUS.md`. The decisions the
README already took are not argued again here.

Code lives in `apps/web-console-next/src/lib/up/safety/` (logic, no DOM) and
`src/components/up/safety/` (screens). The shared files (`messenger.ts`,
`message-store.ts`, `conversation.tsx`, `settings.tsx`, `contact-info.tsx`,
`chat-list.tsx`) only call into it.

Settings gains a **Privacy** page (`/settings/privacy`, in the Account group).
SF-1 puts "Blocked people" there; SF-3 adds "App lock" and SF-4 "Screen
security" as further panels on the same page.

## 1. Block a person (SF-1)

### What a block does

Asha blocks Ben. From then on:

| | What happens | Who enforces it |
|---|---|---|
| Ben's direct messages to Asha | never reach any of Asha's devices; no push | the server, and each of Asha's devices |
| Ben typing to Asha | not shown | the server, and each of Asha's devices |
| Ben's Status | the key Ben's device sends Asha is dropped like any direct message, so her devices cannot open it; his items are left out of her Status list | server and device |
| Asha's Status | her devices send Ben no key for anything she posts from now on | Asha's device |
| Groups both are in | Ben's messages still arrive (the group is not Asha's alone to filter), but each is collapsed to "Message from someone you blocked" with **Show**, in the thread and in the chat list's preview. Ben is not shown as typing | Asha's device |
| Calls (CL-1, not built yet) | must not ring: see "The one question" below | the calls lane, with the function named below |
| Asha writing to Ben | the composer in their chat is replaced by "You blocked Ben. Unblock them to send a message." | Asha's device |

Ben is not told. His message is accepted and answered exactly as a message to
someone whose devices are off: stored, one grey tick, no delivery or read
receipt ever follows.

A block does not: remove Ben from groups, delete the chat or its history,
hide Asha's profile or membership from Ben, or reach back to Status Ben could
already open (a key already sent stays valid until that item expires, at most
24 hours). It is not lifted by Ben's security code changing or by Ben linking
a new device.

### "The server refuses their direct sends without saying why"

Read as: the server does not deliver, and its answer says nothing. A refusal
with an error status, however worded, would tell Ben's app (and so Ben) that
this send was treated differently, and from that, that he is blocked. So:

- `POST /conversations/{id}/messages` in a direct conversation, from a sender
  the recipient has blocked: every check runs as usual (membership, the exact
  device list, limits); the envelopes for the blocker's devices are then not
  handed to their Mailboxes and no push is sent. The response is the usual
  `201` with an envelope id per device (ids of the usual shape that name
  nothing). Envelopes for the sender's own other devices are delivered, so
  his devices stay in step with each other.
- An ephemeral frame (typing) goes nowhere and is answered as usual.
- `POST /mesh/bridge`: a packet for someone who blocked its sender is answered
  `delivered` (so carriers stop carrying it) and goes nowhere.
- If the block list cannot be read, nothing is delivered and the sender is
  asked to try again (`503`); the bridge answers `retry`. A block is never
  skipped because a read failed.

Known limit: the response's ids for dropped envelopes are made per request, so
a retry of the same send under the same idempotency key is answered from the
idempotency store (same ids), but a second, separate send is not linkable to
the first. Nothing the client does today depends on those ids beyond logging
them as sent.

### The one question: "is this person blocked?"

| Where | Ask | Notes |
|---|---|---|
| Server (messaging-worker) | `blockersAmong(env, orgId, senderUserId, recipientUserIds)` in `handlers/blocks.ts` | Returns the subset of recipients who blocked the sender, or `null` if it could not be read: a caller must then not deliver. The send path and the mesh bridge use it; **the calls lane (CL-1) calls it at ring time** with the caller as sender and the callee as the one recipient, and does not ring a callee in the returned set, answering the caller as for a callee who does not pick up. |
| Device | `messenger.isPersonBlocked(userId)` | Reads the sealed store, so it answers offline. An incoming call offer from a blocked person is dropped here too. |

### What is stored, and what the server learns

- **Server**: table `messaging_blocks (org_id, blocker_user_id,
  blocked_user_id, created_at)`, primary key on the first three, index on
  `(org_id, blocked_user_id)`. Migration `390_messaging_blocks`. The server
  learns that Asha blocked Ben and when: it must, to stop delivery. It learns
  no reason. Rows are deleted when the block is lifted and when either
  account is deleted. At most 1,000 blocks per member per workspace.
- **Device**: `blocked: true` on the person's contact record in the sealed
  message store (absent means not blocked, so no version step is needed and
  older stores read unchanged). It travels in a chat backup and a device
  transfer with the rest of the contact.

### Routes

| Route | Who | Does |
|---|---|---|
| `PUT /v1/organizations/{org}/blocks/{userId}` | a member, for themselves | blocks; idempotent. `422` for yourself and at the cap, `404` for someone not in the workspace |
| `DELETE /v1/organizations/{org}/blocks/{userId}` | a member, for themselves | unblocks; `removed` says whether there was a block |
| `GET /v1/organizations/{org}/blocks` | a member, for themselves | their own list, newest first |

Nobody, owners included, can read another member's block list.

### Keeping devices in step

The server's list is the truth. A device blocks by telling the server first
and only then marking its own store; if the server cannot be reached the
block is not made and the screen says so (a block only one device knew of
would not stop delivery). Each device reads the list whenever its socket
opens and makes its store match, so a block made on the phone holds on the
laptop the next time it connects. Offline, a device keeps and enforces the
list it has, which is what stops a blocked person's message arriving over the
mesh.

### Screens

- **Contact info**: a row "Block Ben" (destructive colour) under the chat's
  actions. It asks first, saying what will happen and that Ben is not told.
  Once blocked the row reads "Unblock Ben" with "Blocked. Their messages and
  Status do not reach you." Unblocking does not ask.
- **The chat with a blocked person**: the bar described above, with Unblock.
- **Settings → Privacy → Blocked people**: each person with Unblock, or a
  sentence saying nobody is blocked and how to block.
- **A group**: the collapsed line, with Show for that one message (not
  remembered: it collapses again when the thread is reopened).

## 2. Report a person, a message or a bot (SF-2)

A report goes to the workspace's owners (README decision 2). The server holds
no message content, so a report contains only what the reporter chooses to
send from their own device.

### Making a report

- **Where**: "Report" in a message's menu (other people's text messages
  only), "Report Ben" in contact info under Block, and the existing Report on
  a bot's chat.
- **The dialog** asks for a reason (spam or a scam, harassment or threats,
  something illegal, something else) and an optional note (500 characters).
  It then offers the reported person's own text messages from the chat it was
  opened from, each with a tick box:
  - opened from a message: that message, ticked, and up to nine before it
    from the same person, unticked;
  - opened from contact info: their latest five, all unticked.
  Nobody else's messages are ever offered, the reporter's own included.
  Photos, files and voice notes are not attached; a captioned one offers its
  caption.
- **What can be reported and attached** is what a person wrote: a text, a
  caption (or a photo's, file's or voice note's label when it has none), and
  a poll, which is attached as its question and options in plain text. A
  shared place (AC-8) is attached as the line it was sent with: the pin, its
  label if it has one, and the coordinates to five places, which is what the
  reporter was sent and what the card shows; the reporter ticks it knowing
  that. A contact card is attached as the line with the name on it, without
  the member's id. A voice note (MD-4) is attached as its label and length
  only: never the recording, its shape or its key. A
  notice is nobody's message and has no Report in its menu and is never
  offered as an attachment: a call, a change to a group or its settings,
  disappearing messages, a security code or device notice, and a message
  that could not be decrypted. Nor is a message deleted for everyone. To
  report a person over a call or what they did to a group, report them from
  their contact info and say so in the note.
- **What is said before sending**: that messages are end-to-end encrypted and
  nobody outside the chat can read them unless attached; that a ticked
  message leaves that protection, is sent to Up, kept encrypted with a key
  used only for reports, shown only to the workspace's owners, and deleted
  when an owner dismisses the report or after 90 days; and a line that counts
  exactly what will go ("1 message from Ben will be sent for the owners to
  read", or "Nothing from your chats will be sent"). Send is disabled until a
  reason is chosen.
- **After sending**: "Report sent. The owners can now see it. Ben is not
  told. You will not hear what the owners decide", with "Block Ben too".
- **A bot**: reporting a bot from its chat tells Up's team as before
  (`bots_reports`) and now also files a report with the workspace's owners:
  the bot's id and @username and a reason, no messages (a bot's chat is not
  this context's to quote).

### What is stored, and what the server learns

`messaging_reports` (migration `391_messaging_reports`): id, workspace,
reporter, the reported member **or** the reported bot's id and @username (a
check constraint allows exactly one), reason, note, the attached messages
(JSON: sender, time, text; only those three fields are kept, whatever was
sent), state (`open`, `dismissed`, `acted`), who resolved it and when, and
when it was made.

**This is the first and only message content the server holds**, and only
what a reporter chose to send it. It is never stored readable:

- The note and the attached messages are sealed before they are written:
  AES-256-GCM under `REPORTS_KEY`, a 32-byte secret messaging-worker holds
  for nothing else, with the report's id and the field's name as associated
  data (so one report's text does not open as another's). Stored form:
  `rs1.<iv>.<ciphertext>`, or the empty string for "nothing".
- `REPORTS_KEY` is generated at deploy when the environment has none
  (`tooling/deploy/reports-key.mjs`, in messaging-worker's pre-deploy, as the
  mesh signing key is) and is never replaced, printed or written to disk.
  Without a usable key a report is refused (`503`) rather than stored
  readable. With a different key, or a damaged row, the owners see the report
  without its text and a line saying it could not be opened.
- It is opened only to answer `GET` and `PATCH …/reports` for the workspace's
  owners. No other route reads it, and nothing of it is logged.
- **Dismissing a report deletes its note and attached messages at once**; who
  reported whom, why and when stays until the row is swept.
- The server cannot check that an attached message is what was really sent
  (it never saw the original); the owners' screen says so on every report.
- `no-plaintext.test.ts` names the table as the one exception, allows its two
  text columns to be sealed or empty and nothing else, and checks a
  conversation alone leaves the table empty; `reports.test.ts` checks no
  readable word of a report is in the database.

Also:

- Kept 90 days from when it was made, whatever its state, then swept
  (`RETENTION_RULES`). A report past 90 days is not listed even before the
  sweep runs. Deleted earlier when the reporter's or the reported member's
  account is deleted.
- At most 20 open reports per reporter per workspace, 10 messages a report,
  2,000 characters a message (the device cuts longer text and marks the cut).
- Report routes never go through the edge's idempotency store, which would
  keep a copy of an answer that can contain the attached text.
- No audit event is written for making or resolving a report (an owner's
  suspension of a bot is audited, below); nothing of a report is logged.

### Deploying it: what reads the new tables

A Worker can deploy minutes before its migration is applied (SF-1's
incident, in IMPLEMENTATION-STATUS.md). So, for the minutes when
`messaging_reports` (391) or `bots_workspace_suspensions` (392) does not
exist yet:

- **Nothing a person already does reads either table.** The send paths
  (people's and bots') do not: a suspended bot is refused from
  `bots_bots.status`, as before, and 392 is only the record of who suspended
  it. A bot keeps sending and receiving whether or not 392 exists.
- **Three existing operations gained a DELETE on a new table**: deleting an
  account (reports made by and of the member), the retention sweep (reports
  past 90 days), and deleting a bot (its suspension record). Each runs that
  one DELETE in a step of its own and skips it when the error is exactly "no
  such table" for that table (`isMissingTable`, packages/db): with no table
  there is nothing to delete, and the operation carries on. Any other
  failure fails as before. Tests rename each table away and run all three.
- **The new routes** (reports, a workspace's bot suspension) answer 500
  until their table exists, and change nothing.

`isMissingTable` is for deletes only. It is never used to decide what
someone may do or see.

### Routes

| Route | Who | Does |
|---|---|---|
| `POST /v1/organizations/{org}/reports` | any member | reports a current member of the workspace, or a bot. `422` for yourself or at the cap, `404` for someone not in the workspace |
| `GET /v1/organizations/{org}/reports` | owners | the workspace's reports of the last 90 days, open ones first, then newest first |
| `PATCH /v1/organizations/{org}/reports/{id}` | owners | `dismissed` or `acted`, once; `404` if it is not open |
| `POST /v1/bots/{botId}/suspension` `{ orgId }` | owners of `orgId` | suspends the bot, if its owner is a member of that workspace |
| `DELETE /v1/bots/{botId}/suspension?orgId=` | owners of `orgId` | lifts a suspension that workspace made |

"Owners" is the policy action `organization.messaging.reports.review`, held
by the owner role only. Another member gets `403`; someone outside the
workspace the usual `404`.

### Reviewing

Settings → Workspace → **Reports**, rendered for owners only. Each report
shows who was reported, the reason, who reported and when, the note, and the
attached messages under "Attached by Chiara from their own device. Up cannot
confirm these are the messages as sent." An owner can:

- **Dismiss** it.
- **Remove from workspace** (a person who is still a member): asks first,
  uses membership's existing removal, then marks the report acted on. HD-8
  already ends the removed member's messaging.
- **Suspend bot** (a bot report): asks first, saying the bot stops for
  everyone until an owner of this workspace lifts it, and that it goes in
  the audit trail. On the resolved report, **Lift suspension**.

Resolved reports stay listed below the open ones, marked, until they are 90
days old. The reported person is never told who reported them, and the
reporter is not told the outcome.

### Suspending a bot: what an owner can and cannot do

Bots belong to people, not to workspaces: a bot has an owner and no
workspace, and a suspension is global. So a workspace's owner may suspend a
bot only when **the bot's owner is a member of that workspace** (their own
people's bot). bots-worker checks both halves with membership-worker and
policy-worker and fails closed if either cannot be asked. Anyone else's bot
is refused with `bot_owner_not_a_member`; the screen then says it belongs to
someone outside the workspace and that Up's team, who have the report too,
can suspend it.

A suspension made this way is recorded in `bots_workspace_suspensions`
(migration `392`: bot, workspace, who, when) in the same batch that suspends
the bot, and written to that workspace's audit trail (`bot.suspended`,
category `safety`, with the owner as actor). If the audit entry cannot be
written the suspension is undone and the route answers `503`. An owner of the
same workspace can lift it (`bot.suspension_lifted` in the trail). A
suspension with no such record is an operator's, or another workspace's, and
cannot be lifted this way; suspending an already suspended bot changes and
records nothing. Before suspending, the owner's screen looks the reported @username up
and refuses to act if it names a different bot from the reported id.

## 3. App lock (SF-3)

App lock protects the open app from someone holding the unlocked device
(README decision 3). The stored data is already sealed; the lock adds no key,
and the settings page says so in one sentence.

### Proving it is the owner

- **Native apps**: a Capacitor plugin `UpLock` with two calls. `available()`
  says whether the phone has a screen lock and what it will offer first (never
  shows a prompt). `authenticate({ reason })` shows the system's own prompt
  and answers yes or no; Up never sees a face, a fingerprint or the passcode.
  - iOS (`UpLockPlugin.swift`): `LAContext`, policy
    `.deviceOwnerAuthentication`: Face ID or Touch ID, with the device
    passcode as the fallback. `NSFaceIDUsageDescription` is in Info.plist.
  - Android (`lock/UpLockPlugin.java`): on Android 11 and later the system's
    `BiometricPrompt` allowing `BIOMETRIC_WEAK | DEVICE_CREDENTIAL`; on
    Android 8 to 10 the system's "confirm your screen lock" screen. Framework
    classes only, no new dependency; `USE_BIOMETRIC` is in the manifest.
  - A phone with no screen lock cannot turn app lock on; the switch is
    disabled and says why. A cancel, a failure and a prompt that could not be
    shown are all "no".
- **Web**: a passcode of 6 to 32 digits, chosen twice when the lock is turned
  on; a single repeated digit and digits in a row are refused. Kept as a
  PBKDF2-SHA-256 verifier (310,000 iterations, its own 16-byte salt) in this
  browser's local storage; the passcode itself is never stored. Four wrong
  tries are free; from the fifth the next try waits 30 seconds, doubling up
  to five minutes, and the wait outlasts a reload. There is no recovery:
  forgetting it means wiping this browser from the lock screen and linking it
  again, and the page says so before the passcode is chosen.

### When it locks

"At once, when I leave Up", or after 1, 5 or 30 minutes away. Each time the
page is hidden (and on `pagehide`) the time is noted; when it is shown again
it locks if it has been away that long. "At once" locks as it leaves.

A start is locked if the lock was held when Up was closed, if it has been
away long enough, or if there is no note of when it was left (a first open
after turning it on elsewhere, cleared storage, a crash): not knowing is not
"just now". A clock that went backwards reads as away long enough. **A
locked screen is remembered**, so reloading or restarting a locked Up never
gets past it, whatever the delay.

### The lock screen

While locked, Up keeps running underneath: messages are still received and a
call in progress is not cut off. Nothing of it can be seen or reached:
`<body>` carries `data-up-locked`, and one rule in `globals.css` makes every
child of it but the lock screen `visibility: hidden`, which covers the app's
own tree and every pop-up, sheet and toast drawn beside it, and takes them
out of focus order and the accessibility tree. On a cold start the mark is
set before the first paint.

The screen shows Up's mark, "Up is locked", Unlock (the system's prompt comes
up by itself once in the native apps; the passcode field on the web), what
went wrong, and **Wipe this device…**, which asks once, says it needs no
unlock and cannot be undone, and then runs the panic wipe (MS-11) and leaves
for the sign-in screen. After a wipe nothing of the lock is left on the
device.

Notifications are content-free already (up-messenger, `push.test.ts`) and
this task changes nothing about them: a locked Up still shows "New message"
and no more.

### Settings → Privacy → App lock

A switch, "Lock" (the four delays), "Lock now", and on the web "Change
passcode". Turning it on, turning it off and changing the passcode each need
the owner again: the system's prompt in the native apps, the current passcode
on the web. Turning it off removes everything the lock kept.

### What is kept, and where

Per member, in the device's local storage (the native apps' web view
storage), never sent anywhere: whether it is on, the delay, on the web the
verifier, when Up was last left, whether it is locked now, and the count of
wrong tries. Nothing goes to the server and no route or table is added.

### Limits

- The lock is the page's own. Someone who can run code in the page's origin,
  or read the browser's storage directly, is not stopped by it; the sealed
  stores are what protect the data.
- In the native apps the app-switcher picture is not covered until SF-4.
- A second tab of the same browser locks on its own schedule (each tab notes
  its own hiding); unlocking one does not unlock another.

## 4. Screen security (SF-4)

In the phone apps only. A browser gives a page no say over screenshots or
the task switcher, so the web has no such setting and shows none.

- **Android**: `FLAG_SECURE` on the activity's window: no screenshots, no
  screen recording or casting of Up's window, and a blank card for Up in the
  recent apps screen.
- **iOS**: a plain cover in Up's colour is put over the page on
  `UIApplication.willResignActiveNotification` and removed on
  `didBecomeActiveNotification`, so the app switcher's picture of Up shows no
  chat. iOS gives an app no way to refuse a screenshot, and the setting's
  text says so. The cover also shows briefly whenever Up stops being the
  active app for another reason (a system prompt, Control Centre).
- **On by default.** The choice lives on the native side (Android
  `SharedPreferences`, iOS `UserDefaults`); an absent value reads as on. It is
  applied when the `UpLock` plugin loads, which is before the page has drawn
  anything, so there is no moment at launch when Up is unprotected while the
  page reads its settings. It is per device and never leaves it.
- **Setting**: Settings → Privacy → Screen security: a switch that shows what
  the native side holds (`getScreenSecurity`) and changes it
  (`setScreenSecurity`), with one sentence saying what it does on that
  platform. If the plugin cannot be asked the switch shows on, which is the
  default.
- The two methods are on the `UpLock` plugin SF-3 added; `AndroidManifest.xml`
  and `Info.plist` are not touched by this task.

## 5. Know when a device changes (SF-5)

Before this, a device linked with the same identity joined silently (the
security code does not change, so nothing showed), and a changed security
code was said only in the direct chat. Code: `lib/up/safety/device-changes.ts`
(the rules) and a few calls in `messenger.ts`.

### "Ben linked a new device"

- Each contact record gains `devices`: the device ids this device has seen
  for that person, sealed with the rest of the contact. Absent in older
  stores and until a whole list has been seen.
- **Learnt from whole lists only.** The first full list of a person's devices
  this device sees (the device list the server returns on a send, or the set
  of prekey bundles it fetches) is remembered and announces nothing: there is
  nothing to compare it with. A single device (one message arriving) never
  starts the record, or a second device that was always there would read as
  new.
- **Announced where the identity is known.** When a session starts with a
  device, or a message arrives from one, that is not in the record, and the
  person's security code is the one already known, the direct chat with them
  gets a notice: a stored message of kind `device_added` with the person's id,
  worded where it is drawn ("Ben linked a new device") as up-actions does for
  its notices. The device is then remembered, so it is said once. Everything
  seen stays remembered (at most 64 ids), so a device that goes and comes
  back is not announced twice.
- If the security code changed at the same time, only that is said (the
  security-code notice already means "this is not the device you knew"); the
  device is remembered without a second notice.
- The member's own new devices are not announced to them (Linked devices in
  Settings shows those). If there is no direct chat with the person yet, the
  device is remembered and nothing is written.
- The notice does not count as unread and raises no notification. In a
  thread it stands alone, like the security-code notice.

### "Ben's security code changed", in groups

When a change of someone's identity key is noticed, the `identity_changed`
notice is written to the direct chat as before **and to every group this
device shares with them and has not left**, naming the person (the group
view already words the notice from `subjectUserId`). The rule that holds a
message for someone the member had verified is unchanged.

### What the server learns

Nothing new. Both notices are things each device notices for itself from
what the server already gives it. So two devices of one member may show a
notice at different times, and a device that was offline while someone
linked and unlinked a device may never show it.

### Limits

- On a device upgraded to this, the first new device of each contact is
  announced only after that contact's full list has been seen once (the next
  send to them, or the next time their bundles are fetched).
- When the new device is found by sending, the notice is written as the
  session starts, so it follows the message that found it rather than
  preceding it. When it is found by a message arriving, it sits just before
  that message.
