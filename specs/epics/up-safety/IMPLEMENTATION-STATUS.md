# up-safety (SF): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| SF-1: Block a person | Merged | #93 |
| SF-2: Report a person, a message or a bot, and review reports | Built, in review | (this pull request) |
| SF-3: App lock | Not started | |
| SF-4: Screen security | Not started | |
| SF-5: Know when a device changes | Not started | |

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
