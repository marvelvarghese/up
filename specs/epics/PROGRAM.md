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
