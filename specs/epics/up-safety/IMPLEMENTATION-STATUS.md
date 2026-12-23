# up-safety (SF): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| SF-1: Block a person | Merged | #93 |
| SF-2: Report a person, a message or a bot, and review reports | Merged | #104 |
| SF-3: App lock | Built, in review | (this pull request) |
| SF-4: Screen security | Built, in review | (this pull request) |
| SF-5: Know when a device changes | Built, in review | (this pull request) |

## SF-1: Block a person

**What shipped**

- Server: `messaging_blocks` (migration `390_messaging_blocks`) and three
  routes, `PUT` and `DELETE /blocks/{userId}` and `GET /blocks`, each for the
  member's own list only. The send path, the typing frame and the mesh bridge
  leave a blocked sender's direct envelopes out of the blocker's Mailboxes and
  send no push; the sender's answer is the usual one. One function answers
  "who among these blocked this sender": `blockersAmong` in
  `apps/messaging-worker/src/handlers/blocks.ts`, which the calls lane is to
  use at ring time. Account deletion removes blocks made by and of the
  account. The routes are in the authorization table, the edge's route table,
  the retention page and the privacy policy.
- Device: the block is kept on the contact in the sealed store
  (`blocked: true`), read from the server whenever the socket opens, and
  enforced on the device as well: a blocked person's direct messages and
  typing are dropped on any road (the mesh included), their Status is neither
  kept nor listed, and they are sent no key for the member's new Status.
- Screens: Block and Unblock in contact info (Block asks first); a bar with
  Unblock where the composer was; a new Settings → Privacy page listing
  blocked people; in shared groups a blocked person's message is collapsed
  to one line with Show, in the thread and in the chat list's preview.
- `design.md` for the whole epic.

**Departures and sharpenings**

- The contract said "the server refuses their direct sends without saying
  why". It is built, and the contract now reads, as: the server does not
  deliver them and answers exactly as for any other send. An error status
  would itself tell the blocked person's app. Reasoning in design.md.
- Settings had no Privacy page; this adds one (Account group). Read receipts
  stay where they were, under Notifications.
- A blocked person's group messages still count as unread and still raise
  the group's notification on the blocker's devices; only their content is
  collapsed.
- Calls (CL-1) merged to main while this was in review. Their signals travel
  as direct envelopes and ephemeral frames, so the server's filter and the
  device's two checks already drop a blocked person's call before it can
  ring. That follows from reading the code; there is no test of "a blocked
  person's call does not ring" yet.

**Not verified**

- Nobody has real phones here. The screens were exercised in Chromium against
  the in-process fake server with real libsignal (`e2e/safety-block.spec.ts`),
  and the server against its own test harness. Nothing was tried on an iPhone
  or an Android phone, and the mesh road was tested only as "a delivery the
  server did not filter", not over radios.
- Not tried on stage with the two test accounts: that needs a signed-in,
  linked device, which this session does not create.
- That a block survives a changed security code is in the code
  (`observeIdentity` keeps it) but has no test of its own.
- Screenshots: `design/sf1-block/`.

**Live check of the previous task (BT-10, mesh-and-bots lane)**

BT-10 merged as `035456c`. Stage and prod both serve that commit
(`/up-build.json`), and the workspace layout script on each contains the new
bot chat row. Main's run for the merge finished green, every lane, with
migration 410 applied by `db-migrate` on stage and on prod. Not checked
signed-in, and not on a phone.

## SF-2: Report a person, a message or a bot, and review reports

**What shipped**

- Report from a message's menu, from contact info and from a bot's chat. The
  dialog shows exactly what will be sent; messages are attached only by
  ticking them, and only the reported person's own text is offered.
- Server: `messaging_reports` (migration `391_messaging_reports`), three
  routes on messaging-worker (`POST`, `GET`, `PATCH …/reports`), a 90-day
  retention rule, and deletion with either account. Owners only for reading
  and resolving, through a new policy action
  `organization.messaging.reports.review` on the owner role.
- Owners' queue in Settings → Workspace: dismiss, remove the member (the
  existing membership route, then the report is marked acted on), or suspend
  a bot.
- What a reporter writes and attaches is sealed at rest with a key
  messaging-worker holds only for reports (`REPORTS_KEY`, generated at deploy
  by `tooling/deploy/reports-key.mjs`), opened only for the workspace's
  owners, and deleted when a report is dismissed.
- bots-worker: `POST` and `DELETE /v1/bots/{botId}/suspension`, with two new
  service bindings (membership-worker, policy-worker) in its wrangler
  template; `bots_workspace_suspensions` (migration `392`) records which
  workspace suspended a bot, and both acts go in that workspace's audit
  trail.
- The table and routes are on the retention page, in the privacy policy, in
  the authorization and edge route tables, and named as the one exception in
  the no-plaintext test.
- design.md section 2 rewritten as built.

**Departures and sharpenings**

- **Suspending a bot is narrower than the contract's words.** A bot has no
  workspace and a suspension is global, so an owner can suspend only a bot
  that one of their own workspace's members owns; anyone else's bot is
  refused and stays with Up's team. The contract line now says this. An owner
  of the same workspace can lift a suspension their workspace made, and no
  other. (Asked of the orchestrator as `QUESTION SF-2`; built as answered.)
- Bot reports in an owner's queue are the ones their members file from now
  on (a second report beside the existing `bots_reports` row). Reports of
  bots made before this, which name no workspace, stay operator-only.
- The queue shows people's and bots' reports in one list. There is no
  separate count or badge telling an owner that a report is waiting; they
  see it when they open Settings → Workspace.
- Attachments' bytes are never part of a report, only a caption if there is
  one.
- No audit event for making or resolving a report; suspending a bot and
  lifting that are audited.
- A report marked "acted on" keeps its note and attached messages until it
  is 90 days old; only dismissing deletes them early.

**Not verified**

- Nobody has real phones here; the flows ran in Chromium and the phone-sized
  Chromium project against the in-process fake server
  (`e2e/safety-report.spec.ts`), and the Workers against their own test
  harnesses.
- **bots-worker's new service bindings have not run on Cloudflare.** The
  route is tested with a stand-in for membership and policy, and the client
  for them against stand-in Workers; the first real call happens after
  deploy. If a binding were missing the route answers 503 and nothing else in
  bots-worker is affected.
- **`REPORTS_KEY` has not been generated on Cloudflare yet.** The script is
  a copy of the one that makes the bots' key, with the name changed, and its
  dry run works; its first real run is this deploy. Until the secret exists
  a report answers 503 and nothing else in messaging is affected.
- Not tried signed-in on stage, and no report was made there (that would
  write a report into a real workspace).
- Screenshots: `design/sf2-report/`.

**Live check of the previous task (SF-1)**

SF-1 merged as `9386805`. Main's run for it finished green on every lane.
Stage and prod serve a build that includes it, the workspace layout script
on each contains the block code, the edge's `/health` answers 200 and the
new `/blocks` route answers 401 without a session. Not on a phone.

**Not checked with real accounts on stage (SF-1, and the same will hold for
SF-2): needs the owner.** Tried on 2026-12-23 with the two stage test
accounts in two scripted browsers. Each signed in once (stage shows the code
on screen). A new browser then stops at "You already use Up somewhere else"
with two choices: link it, which an existing device of that account has to
approve, or start over, which replaces the account's keys and signs its
other devices out. No session holds a device for either account, and
starting over could sign out the owner's own phone or browser, so neither
was done. No message was sent, nobody was blocked, no report was filed and
no number was added; the two sign-ins leave an unlinked session each and
nothing else. So a block between two real accounts, and a report an owner
reviews, have not been seen working on stage. What stands in for it: the
routes answer, the served build contains the code, and the unit and browser
tests.

**If stage shows "Something went wrong" from a cloud session, it is the
session, not stage.** This container's egress proxy re-spells the `(up)` in
a route chunk's URL (`/_next/static/chunks/app/(up)/…`), stage's asset
server answers that spelling with a redirect back to the first one, and the
browser gives up with too many redirects. `curl` gets 200 for the spelling a
browser asks for. A script can serve those chunks to the page itself
(Playwright `route`, fetching with `curl -g`).

**Incident, 2026-12-23: direct sends answered 503 while SF-1 deployed.**
messaging-worker deployed before migration 390 had been applied (its
dependency on `db-migrate` is advisory, so nothing orders the two). On stage
the Worker went out at 15:51 UTC and the migration finished at 16:03: about
12 minutes. On prod the Worker went out at 16:01 and the migration finished
at 16:03: about 2 minutes. In that time the send path read a table that did
not exist yet and, as it is written to do when blocks cannot be read,
answered direct sends with 503. Group sends were unaffected (blocks are read
for direct conversations only). A client keeps a refused message in its
outbox and retries, so messages were delayed rather than lost. Error rates
were not observed: nothing here can read them. Both environments have the
table now, and SF-1's behaviour is left as it is (reading a missing table as
"nobody is blocked" would be a permanent fail-open for a one-time window).

**The rule from this, for every lane:** a migration that an existing route
will read or write lands and deploys in its own pull request before the code
that uses it (expand, then use). New tables read only by new routes may ship
with those routes, as SF-2's do.

## SF-3: App lock

**What shipped**

- Settings → Privacy → App lock: on or off, when it locks (at once, or after
  1, 5 or 30 minutes away), Lock now, and on the web Change passcode.
- Native apps: a new `UpLock` plugin on both platforms that shows the
  system's own prompt (Face ID, Touch ID or fingerprint, with the device
  passcode as fallback). Web: a passcode kept as a salted PBKDF2 verifier,
  with waits after wrong tries.
- A lock screen that hides everything else in the page, including pop-ups,
  while Up keeps running underneath; the panic wipe works from it without
  unlocking.
- A locked screen is remembered across a reload or restart.
- design.md section 3 rewritten as built.

**Departures and sharpenings**

- The plan said the web passcode would be "six digits or more"; it is 6 to
  32 digits, and obvious ones (one digit repeated, digits in a row) are
  refused.
- Android uses the platform's own prompt classes rather than the AndroidX
  biometric library, so no dependency is added; on Android 8 to 10 that means
  the system's "confirm your screen lock" screen rather than a biometric
  sheet.
- Nothing was changed about notifications: they were content-free already.

**Not verified**

- **Nobody has real phones here, and the two native plugins have never run.**
  They are written against the platform documentation and checked only by
  the CI builds compiling them (`mobile.yml`) and by a test that reads the
  sources. Whether Face ID, a fingerprint or the device passcode really
  unlocks Up on an iPhone or an Android phone is untested. In the browser
  tests the plugin is a stand-in that answers yes or no.
- The lock was exercised in Chromium and the phone-sized Chromium project
  only (`e2e/app-lock.spec.ts`), not in Safari or Firefox.
- That a call survives the lock (the app keeps running underneath) follows
  from how the lock hides the page; no test makes a call while locked.
- Screenshots: `design/sf3-app-lock/`.

**Also in this pull request: a mesh test that failed by chance**

`packages/mesh/test/codec.test.ts` put 20 000 random ids through the seen-packet
memory and required that none be taken for a repeat. Behind the exact set
are two Bloom filters (2^18 bits, five hashes, 4 000 ids each), which answer
"seen" for a fresh id about 4 times in a million when both are full: by
design. So the test failed about one run in fourteen, on any lane. Its ids
now come from a fixed seed and its bound from the filters' configured rate.
No product code changed. What a false positive does: that one phone drops a
real mesh packet as a repeat, at most about 4 in a million fresh packets
once it has seen 8 000 ids; other phones in range relay it independently and
delivery through the server is not affected.

**Live check of the previous task (SF-2)**

SF-2 merged as `0c5d1ba`. Main's run for it finished green on every lane.
Stage and prod serve that commit (`/up-build.json`), the edge's `/health`
answers 200, and `/reports` answers 401 without a session on both.
`db-migrate` applied 391 and 392 on stage and on prod, and bots-worker
deployed on both with its new bindings. Not checked signed in (see "Not
checked with real accounts on stage" above), so no report has been made or
reviewed on Cloudflare, and the bots-worker bindings have not been called.

**Found: the stage lane wrote `REPORTS_KEY` to the prod Worker.** The
pre-deploy command named `--env prod` literally (as the mesh signing key's
and the bots' key's did), and the stage lane ran it as written. The deploy
logs show the same thing each time one of the three keys first appeared:
stage "generated", then prod "exists". So the stage Workers have none of
the three, and a report on stage answers 503; prod has always had its keys.
Fixed in pull request #115: the scripts take the lane's own environment and
refuse a command that names another. Not seen directly: nothing in this
session can list a Worker's secret names.

## SF-4: Screen security

**What shipped**

- Android: `FLAG_SECURE` on Up's window. iOS: a cover over Up while it is
  not the active app, so the app switcher shows no chat.
- On by default; the choice is kept on the native side and applied when the
  plugin loads, before the page draws.
- Settings → Privacy → Screen security, in the phone apps only, with a
  sentence per platform (the iPhone's says screenshots cannot be stopped).
- design.md section 4 rewritten as built.

**Departures and sharpenings**

- The plan named a separate `UpLock.setScreenSecurity(on)` call applied "at
  launch"; it is applied in the plugin's `load()`, and there is a
  `getScreenSecurity()` so the page shows what the phone holds rather than
  its own guess.
- The iOS cover is Up's plain colour, not a copy of the launch screen.
- Stacked on SF-3 (it extends the plugin SF-3 adds), so its pull request
  follows SF-3's.

**Not verified**

- **Nobody has real phones here, and this task is almost all native code
  that has never run.** That a screenshot is refused on Android, that the
  recents card is blank, and that the iPhone's switcher shows the cover are
  untested; the checks are the CI builds compiling the two files and a test
  that reads them. In the browser tests the plugin is a stand-in.
- Not checked: Android's behaviour with a second display or casting, and
  whether the iOS cover is up in time on every way of leaving the app.
- Screenshot: `design/sf4-screen-security/`.

## SF-5: Know when a device changes

**What shipped**

- A direct chat says "Ben linked a new device" the first time this device
  meets a device of Ben's it had not seen, when his security code is
  unchanged.
- A group says "Ben's security code changed" in the group itself, as well as
  in the direct chat with him.
- The contact record remembers which devices were seen (`devices`, optional,
  so older stores read unchanged). Nothing new is sent to or kept by the
  server.
- design.md section 5 rewritten as built.

**Departures and sharpenings**

- The plan had the device record grow from every list the server returns.
  Built stricter: the record starts from the first whole list, and a new
  device is announced only where its identity is known to be the one already
  seen (a session starting, a message arriving). Found by a test: with the
  looser rule, a contact's second device that had always been there was
  announced as new, and someone who started over with a new identity got both
  notices.
- When the security code changed, only that notice is written.
- The notice is plain text; it does not link to the safety number screen.

**Not verified**

- Covered by unit tests with the real messenger over the in-process fake
  server (`safety-device-changes.test.ts`); there is no browser test that
  links a second device and watches the notice appear, and nothing was tried
  on real phones or on stage.
- Not tested: a person with many devices linking several at once, and a
  group left and rejoined between the change and the notice.
- A test of the groups lane (`groups-settings.test.ts`, "who can edit the
  name, photo and description") fails about one run in three on plain main,
  with or without this change; reported to the orchestrator.
