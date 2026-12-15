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
