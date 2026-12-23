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

- **Making one**: "Report" in contact info, in a message's menu (other
  people's messages only) and on a bot's page (which exists: `bots_reports`).
  The sheet asks for a reason from a short list (spam, harassment, something
  illegal, something else) and an optional note (500 characters). When opened
  from a message, that message is attached and the reporter may add up to the
  nine before it from the same sender; from contact info, attaching the last
  five messages from that person is offered, off by default. The sheet shows
  exactly what will be sent, and says that it leaves end-to-end encryption:
  the owners, and the server, will be able to read what is attached. After
  sending, it offers to block the person.
- **Stored**: `messaging_reports` (migration 391): id, org, reporter, the
  reported person, reason, note, the attached messages as the reporter's
  device sent them (sender, time, text; no attachments' bytes), state (open,
  dismissed, acted), who resolved it and when. Kept 90 days from creation,
  then swept; listed on the retention page and in the policy. One member can
  have at most 20 open reports.
- **Reviewing**: Settings → Workspace → Reports, for owners only (the policy
  engine gains `messaging.reports.review`). People's reports and bots'
  reports in one list, newest first. An owner can dismiss a report, remove
  the member from the workspace (the existing membership route, behind a
  confirmation), or suspend the bot (a new owner-only route on bots-worker
  that sets what an operator sets by SQL today). The reported person is not
  told who reported them, and the reporter is not told the outcome.
- **Routes**: `POST /reports` (any member), `GET /reports` and
  `PATCH /reports/{id}` (owners), `POST /bots/{id}/suspension` (owners).

## 3. App lock (SF-3)

App lock protects the open app from someone holding the unlocked device
(README decision 3). The stored data is already sealed; this adds no key.

- **Native apps**: a small Capacitor plugin `UpLock` with one call,
  `authenticate(reason)`. iOS: `LAContext` with
  `.deviceOwnerAuthentication` (Face ID or Touch ID, falling back to the
  device passcode). Android: `BiometricPrompt` allowing
  `BIOMETRIC_STRONG | DEVICE_CREDENTIAL`. If the device has no screen lock,
  the switch cannot be turned on and says why.
- **Web**: a passcode of six digits or more, chosen when the lock is turned
  on. Kept as a PBKDF2-SHA-256 verifier with its own salt in the device's
  local storage; five wrong tries make the next try wait, doubling up to five
  minutes. Forgetting it means signing this browser out (which the lock
  screen offers) and linking it again.
- **When it locks**: at once, or after 1, 5 or 30 minutes away (the page
  hidden, or the app in the background). The time away is measured against a
  timestamp written when the app leaves, so a killed and reopened app is
  locked too.
- **The lock screen** covers everything inside the device gate: no chat
  list, no names. It is drawn before the store's contents are rendered. It
  offers Unlock and the panic wipe (which needs no unlock, as now).
  Notifications are already content-free and stay so.
- **Kept**: on, the delay, and on the web the verifier: per device, in local
  storage (the native apps' web view storage). Nothing goes to the server.

## 4. Screen security (SF-4)

- **Android**: `FLAG_SECURE` on the activity's window: no screenshots, no
  screen recording, a blank card in the recents screen.
- **iOS**: a cover (the launch screen's look) is put over the web view on
  `willResignActive` and removed on `didBecomeActive`, so the app switcher
  shows no chat. iOS gives apps no way to forbid a screenshot; the setting's
  text says so.
- **Setting**: Settings → Privacy → Screen security, a switch, on by default
  in the native apps and absent on the web. The native side keeps its own
  copy of the setting (UserDefaults, SharedPreferences) and applies it at
  launch, before the web view draws, through `UpLock.setScreenSecurity(on)`.
- Edits to `AndroidManifest.xml` and `Info.plist` are kept to what these two
  tasks need (the Face ID usage sentence), since HD-10 edits both.

## 5. Know when a device changes (SF-5)

Today a new device linked with the same identity joins silently, and a
changed security code shows a notice only in the direct chat.

- **A new device**: each contact record gains `devices`, the device ids this
  device has seen for that person (from prekey bundles and from the device
  lists the server returns on a send). When a list shows an id not in the
  record, and the record already had at least one, the direct chat with that
  person gets a notice "Ben linked a new device", stored as a message of kind
  `device_added` with the person's id as data and worded at view time (as
  up-actions does for its notices). The first list seen for a person writes
  no notice. The notice links to the safety number screen.
- **A changed security code, in groups**: when `observeIdentity` records a
  change, the `identity_changed` notice is written to every group this device
  shares with that person, as well as to the direct chat; the group's notice
  names the person.
- Nothing new goes to the server; both are things each device notices for
  itself, so two devices of one member may show the notice at different
  times.
