# The build-out programme (from 2026-12-23)

An audit on 2026-12-23 compared Up with what people expect of a messenger and
with its own records. The owner then asked for everything it found to be
built, merged and deployed, by several coding sessions working at once. This
page is the map: which epics exist, who builds what, in what order, and the
rules that keep parallel sessions from breaking each other. A session
starting work reads this page after `AGENTS.md` and
`up-messenger/HANDOFF.md`.

## The epics

| Epic | Prefix | What it is | Lane |
|---|---|---|---|
| [up-hardening](up-hardening/README.md) | HD-5 … HD-10 | fixes the audit asked for first: sign-in, CI that runs the tests, the web framework, removal from a workspace, retention, client reliability | security (first) |
| [up-mesh](up-mesh/README.md) | MS-14 | the Mesh page in Settings | mesh and bots |
| [up-bots](up-bots/README.md) | BT-9, BT-10 | typing and button answers; bot chats in their place in the list | mesh and bots |
| [up-actions](up-actions/README.md) | AC-1 … AC-9 | edit, delete for everyone, forward, star, message info, mentions, polls, location, ask again | actions |
| [up-media](up-media/README.md) | MD-1 … MD-8 | preview and albums, paste and drop, video, voice notes, links, storage, backups with photos, emoji | media |
| [up-flow](up-flow/README.md) | FL-1 … FL-8 | chat-row actions, mute, drafts, search, unread divider, offline web app, badges, shortcuts | flow |
| [up-groups](up-groups/README.md) | GR-1 … GR-6 | description and admins, admin-only groups, invite links, Status replies and audience, broadcast lists | groups (second wave) |
| [up-safety](up-safety/README.md) | SF-1 … SF-5 | block, report and review, app lock, screen security, device-change notices | safety (second wave) |
| [up-calls](up-calls/README.md) | CL-1 … CL-4 | voice and video calls | calls (second wave) |
| [up-reach](up-reach/README.md) | RC-1 … RC-5 | languages, right-to-left, accessibility, text size | reach (last) |

A lane is one coding session working through its tasks in order. The first
wave (security, mesh and bots, actions, media, flow) starts at once. The
second wave starts as first-wave lanes finish. `up-reach` runs last, because
it touches every screen.

## How a task lands

1. One task, one pull request, from the latest `main`. The task's contract is
   `tasks/<KEY>.TaskContract.yaml`; its `doneWhen` lines are what must be
   true. An epic's first task also writes its `design.md`.
2. Tests come with the change. Before pushing: `pnpm install`,
   `pnpm typecheck`, `pnpm lint`, the suites of everything touched, and for
   the console the Playwright suite on Chromium at least.
3. The commit carries the trailer `Orun-Task: <KEY>`. The pull request is
   opened as a draft, with "What", "Checked" and the line `Orun-Task: <KEY>`.
4. The epic's `IMPLEMENTATION-STATUS.md` is updated in the same pull request:
   what shipped, every departure from the design, what is not verified.
5. When every check is green and the branch contains the latest `main`, the
   session tells the orchestrating session, which reviews, merges and
   answers. A session does not merge its own pull request.
6. The merge deploys, stage and then prod. The session checks the run on
   `main`, probes what it can on the live environments, and records the
   result in its next pull request.

## Rules for working at the same time

- **The big shared files.** `lib/up/messenger.ts`, `lib/up/wire.ts`,
  `lib/up/message-store.ts`, `components/up/conversation.tsx` and
  `components/up/settings.tsx` are edited by several lanes. Put new logic in
  new files under your lane's folder and touch the shared files only where
  they must call it. No reformatting, no moving code, no renames there.
- **New wire kinds** are additive. A client that does not know a kind acks
  and ignores it; keep it that way, and say in `design.md` what an older
  client shows.
- **The stored format.** A change to the message store's shape needs a
  version step that opens older stores, and a test that does.
- **Migrations.** Each lane has a block of numbers (its epic's README names
  it): hardening 340–349, actions 350–359, media 360–369, flow 370–379,
  groups 380–389, safety 390–399, calls 400–409, bots 410–419, reach
  420–429. Register each in `packages/db/src/manifest.ts` in numeric order.
  Never edit an applied one.
- **A new table or route** goes into the retention page
  (`up-launch/retention.md`), the privacy policy's list, the authorization
  table (`tests/messaging-worker/src/route-authorization.test.ts`) and the
  edge's route table; the tests that hold those lists will say so.
- **What does not change.** The server never sees plaintext, private keys or
  Status keys. No presence. Only the edge, the console and Bot Studio are
  public. No secret, token, sign-in code or message text in a log, a commit
  or a pull request.
- **Things only the owner has** (a secret, a store account, a real phone):
  build the feature so it is inert and safe without them, write the step in
  the component's runbook, record it under "not verified", and carry on.

## Where it stands (2026-12-24)

Every task of the programme is merged to `main` and deployed by its merge.
The last was `f1a53c2`. What follows is the record a reader needs before
relying on any of it.

### What merged

| Epic | Tasks | Pull requests |
|---|---|---|
| up-hardening | HD-5 … HD-10 | #72, #79, #82, #89, #92, #98, #100 |
| up-mesh, up-bots | MS-14, BT-9, BT-10 | #74, #81, #85 |
| up-actions | AC-1 … AC-9 | #73, #77, #83, #88, #96, #99, #102, #105, #111 |
| up-media | MD-1 … MD-8 | #75, #78, #87, #90, #110, #117 (MD-6 to MD-8), #122 (a test) |
| up-flow | FL-1 … FL-8 | #76, #80, #84, #94 (a test), #97, #101, #109, #116 (FL-7, FL-8), #121 |
| up-groups | GR-1 … GR-6 | #91, #103, #106, #113 (GR-4 to GR-6) |
| up-safety | SF-1 … SF-5 | #93, #104, #114 (SF-3 to SF-5) |
| up-calls | CL-1 … CL-4 | #86, #95, #107, #112 |
| up-reach | RC-1 … RC-5 | #108, #118, #119, #120 (RC-2, RC-3) |
| deploy tooling | key scripts | #115 |

From 20:00 UTC on 2026-12-23 the owner asked for tasks to be combined: a
lane's remaining tasks went in as one pull request, one commit per task, and
lanes stopped running test suites locally, so CI on the pushed head is the
test evidence for everything merged after that.

### What went wrong on the way, and what changed

- **SF-1's deploy (2026-12-23, about 15:51 to 16:03 UTC).** messaging-worker
  went live before migration 390 had applied, and SF-1's send path refuses a
  direct send when it cannot read the block list: direct sends answered 503
  for about 12 minutes on stage and about 2 on prod. Clients retry from the
  outbox; error rates were not observed. Since then: a migration that an
  existing route depends on lands first in its own pull request, or the code
  tolerates the table or column being absent (GR-3, SF-2 and CL-4 do the
  latter, each with a test). Deploy lanes are still not ordered after
  `db-migrate`; see the pipeline options below.
- **Keys written to the wrong environment.** The three pre-deploy key scripts
  carried a literal `--env prod`, so the stage lane wrote each new key to the
  prod Worker and stage had no `MESH_SIGNING_KEY` (since 2026-12-15),
  `BOT_SECRETS_KEY` (2026-12-16) or `REPORTS_KEY`. #115 makes the scripts
  take the lane's own environment and refuse another; its deploy printed
  "generated … on stage" for all three. That the stage lane could write a
  prod Worker's secret at all is unchanged.
- **Two deploys of one component at once.** Runs on `main` are not ordered
  against each other, so an older run can finish last and leave an
  environment on an older build (the stage console, 16:16 UTC). A manual
  `workflow_dispatch` of `ci.yml` for an environment redeploys every
  component from `main`.
- **The offline worker in Firefox.** After FL-6, Firefox jobs showed a page
  that stops part-way after a reload ("Opening your keys…"), a different test
  each time. Not reproduced in a real Firefox and not proven to be the
  worker. #121 makes `sw.js` register no fetch handler in Firefox as a
  precaution, so Firefox has no offline opening. If the stall returns with
  #121 in, the worker is cleared and the crypto worker's start is next.
- **Tests that failed by the clock or by chance**, each fixed where it lived:
  the star spec in the 16:00 and 04:00 UTC hours, the mesh dedupe test's
  zero-false-positive assertion, the groups tests' same-millisecond stamps,
  axe scanning a menu mid fade-in, a 50 ms wall-clock bound.

### Not verified

Nothing in the programme was exercised between signed-in accounts on stage
or prod: a new browser cannot join a test account without an existing device
approving it or the account starting over, and no session did either. Nothing
native ran on a phone or a simulator: the apps were compiled in CI only (app
lock, screen security, CallKit and the Android call screen, camera,
microphone and location prompts, badges, haptics). Voice notes were not
recorded on Safari's engine; video calls were seen only in test builds of the
browsers, where WebKit sometimes freezes a picture and the app re-attaches
it. No relayed call, no real call push, no real screen reader. Link previews
were not fetched from a deployed Worker against the real internet, and
Cloudflare's refusal of private addresses at connect time is from its
documentation. The Hindi, Malayalam, Spanish and Arabic catalogues are
machine-drafted and unreviewed. `orun validate` and `orun plan` were never
run locally (the CLI is not in the cloud sessions); CI's plan job ran them.
Each epic's `IMPLEMENTATION-STATUS.md` has its own list.

### Decisions the owner has not taken

- **Pipeline.** (1) Make each D1-reading Worker's deploy lane wait for
  `db-migrate` on pushes to `main`. (2) Stop prod verify lanes taking a
  runner and waiting for stage on pull requests. (3) Have a deploy refuse to
  replace a newer build, which needs each Worker to report its commit on
  `/health`. (4) Split the browser suite across jobs: mobile-safari passed 30
  minutes and its limit was raised to 45 (#117).
- **Signed-in checks on stage**: approve link codes from a device the owner
  holds, allow "Start over" on the two test accounts, or do them by hand.
- **Link previews** ship off by default, and when on they are fetched 600 ms
  after typing stops, before Send, so a one-time link is used up.
- **Firefox** has no offline opening until the stall is understood.
- **Branch protection** on `main` requiring the "Unit tests" check.

## Waiting on the owner

These are not built around; they are recorded so nothing waits silently.

| What | Needed for |
|---|---|
| A sending domain verified in Cloudflare Email Service (LN-1) | email sign-in and invitations on prod |
| The domain's zone in the Cloudflare account (LN-2) | Up on its own domain |
| Twilio secrets on identity-worker | texted sign-in codes; then the phone-only switch |
| Apple and Google developer accounts, signing secrets, APNs and FCM keys | the store builds, push to a closed app, calls that ring (CL-4: built and inert until the keys exist; the steps are in `apps/mobile/docs/runbook.md`, "Calls that ring a closed app") |
| A Cloudflare Realtime TURN key, set as `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` on messaging-worker (its runbook, "Calls: the relay") | calls between networks with no direct path (CL-1). Without it the route answers "no relay" and the app says so |
| VAPID keys on messaging-worker, if not yet set | Web Push |
| Real phones | every "check on a phone" line in `up-mesh`, and the battery budget |
| A lawyer's review | the privacy policy and terms |
| A native speaker for each of Hindi, Malayalam, Spanish and Arabic | the catalogues, which are machine-drafted (RC-2) |
| A look in the Cloudflare dashboard at bots-worker's cron trigger and messaging-worker's logs | that the sweep fires and the attachment backfill ran (HD-9a); no session could read them |
