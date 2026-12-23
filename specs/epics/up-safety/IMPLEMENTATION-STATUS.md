# up-safety (SF): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| SF-1: Block a person | Built, in review | (this pull request) |
| SF-2: Report a person, a message or a bot, and review reports | Not started | |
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
