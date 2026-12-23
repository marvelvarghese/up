# bots-worker: runbook

## How it deploys

A merge to `main` that touches `apps/bots-worker` deploys it to stage and
then prod, like every Worker. Its tables come from `infra/db-migrate`
(migration `300_bots_core` and later); until they apply, its routes answer
500 and the edge's `/v1/bots/*` fails closed.

## Verify

Signed in on stage:

```bash
curl -s https://up-api-edge-stage.cookpool.workers.dev/v1/bots -H "authorization: Bearer $TOKEN"
```

answers `{"data":{"bots":[...]}}`. Without a token it answers 401.

## Common failures

- **401 on every route**: the edge isn't forwarding the actor headers; check
  `apps/api-edge/src/bots-facade.ts` and the `BOTS_WORKER` binding.
- **A leaked token**: the owner rotates it (`POST /v1/bots/{id}/token`); the
  old one stops working at once.

## Reports, and suspending a bot

People report bots from the messenger (the flag on a bot chat). Reports are
rows in `bots_reports`, read by an operator:

```sql
SELECT r.created_at, b.username, r.reason
FROM bots_reports r JOIN bots_bots b ON b.id = r.bot_id
ORDER BY r.created_at DESC LIMIT 50;
```

To suspend a bot (its chats refuse it, its token answers 403):

```sql
UPDATE bots_bots SET status = 'suspended' WHERE username_lower = 'spammybot';
```

and back with `status = 'active'`. Run them with
`wrangler d1 execute up-<env> --remote --command "…"` under the workspace's
Cloudflare credentials.

A workspace's owner can also suspend a bot themselves, from Settings →
Workspace → Reports (up-safety SF-2): `POST /v1/bots/{botId}/suspension` with
the workspace's id. It works only for a bot whose owner is a member of that
workspace, which bots-worker checks with membership-worker and policy-worker
over the `MEMBERSHIP_WORKER` and `POLICY_WORKER` service bindings; without
them the route answers 503. Such a suspension has a row in
`bots_workspace_suspensions` and an entry in that workspace's audit trail,
and an owner of the same workspace can lift it (`DELETE` on the same path).
A suspension made with the SQL above has no such row and only the SQL lifts
it. If you lift a workspace's suspension by SQL, delete its row too:

```sql
DELETE FROM bots_workspace_suspensions WHERE bot_id = '<bot uuid>';
```
