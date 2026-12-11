# up-launch (LN) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the epic's README.

| Task | State | PR |
|---|---|---|
| LN-1 — real mail domain, prod sign-in | Not started: needs a domain verified in Cloudflare Email Service | |
| LN-2 — custom domain | Not started: needs the domain's zone in the Cloudflare account | |
| LN-3 — landing page, privacy policy, terms | Not started: needs the legal entity named in the terms | |
| LN-4 — account deletion, data retention | Built; live once merged and deployed | LN-4 |

## LN-4 — account deletion and data retention

**What shipped**

- **Settings → Profile → Delete account.** The person types their email to
  confirm. Afterwards this browser's keys are deleted and they are signed out.
- **`DELETE /v1/auth/account` at the edge** (`apps/api-edge/src/account-facade.ts`)
  runs four steps, stopping at the first that fails; each is idempotent:
  1. membership-worker dry run. A last owner of a workspace that still has
     members gets 422 `last_owner`, naming those workspaces; nothing is
     deleted.
  2. messaging-worker `DELETE /v1/me/messaging-data`. Every device's Mailbox
     is revoked (its waiting envelopes deleted), then devices, prekeys, push
     subscriptions, device-link requests, Status, conversation places, and
     conversations left with no member.
  3. membership-worker `DELETE /v1/me/memberships`. Memberships, roles and
     invitations to them; a workspace where they were the only member is
     emptied and marked deleted, with its name and slug replaced.
  4. identity-worker `DELETE /v1/auth/account`. Sessions, sign-in codes and
     history, the mail sent to them, sign-in identities, profile photo, and
     the account.
- **Retention**: `packages/db/src/retention` holds one rule per table, applied
  every ten minutes by the messaging worker's existing Cron Trigger, in
  bounded batches, logging only counts. `specs/epics/up-launch/retention.md`
  covers every table the migrations create, with what it holds, how long it
  is kept, and what removes it.

**Verified**

- `tests/messaging-worker/src/account-deletion.test.ts`, over SQLite with
  every migration applied:
  - The messaging purge removes all of the person's rows and every waiting
    envelope, touches nothing of anyone else's, is idempotent, and is refused
    without a person.
  - Membership blockers and purge behave as described, including the
    sole-member workspace.
  - The identity purge removes the account and everything hung on it.
  - Each retention rule deletes exactly what is past its time, works through
    a backlog in batches, and runs against the real schema.
  - Every table and every rule appears in `retention.md`.
- `tests/api-edge/src/account-deletion.test.ts`:
  - The order of the four steps and the actor each step runs as.
  - A wrong or missing email deletes nothing.
  - 422 stops before any deletion.
  - A failed step stops before the account is deleted.
- messaging-worker 460/460, identity-worker 192/192, membership-worker
  165/165, db 668/668, console 490/490. `pnpm typecheck` and `pnpm lint`
  pass. The 12 api-edge failures in `auth-`, `org-` and `project-facade` fail
  the same way on `main`.

**Departures and gaps**

- Attachments in R2 are not deleted with the account (up-hardening R6). R2 is
  not bound in stage or prod yet, so nothing is stored there.
- A deleted person's opaque id stays in their workspaces' audit entries until
  those age out (365 days). Audit entries hold no email.
- There is one retention job, not one per worker. The database is shared, and
  the Workers Free plan's cron triggers are scarce, so the messaging worker's
  existing trigger runs it.
- The edge runs the steps in order, not in a transaction. A failure part-way
  leaves the account in place and the person signed in, and asking again
  finishes the job.

**Not yet verified**: a deletion on stage with a throwaway account. That needs
the merge, and a third test account (only `up-test-a` and `up-test-b` exist,
and neither should be deleted).
