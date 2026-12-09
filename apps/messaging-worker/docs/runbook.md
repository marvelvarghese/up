# messaging-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

Its tables arrive with `db-migrate` (migration `200_messaging_devices_prekeys`).
Until that has applied in an environment, every route answers 503.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth. Reverting does not drop the tables: a
migration that has applied stays applied.

## Verify

The deploy lane's own verify/smoke is the gate. End-to-end behavior is
exercised through `api-edge` (this Worker has no public URL):

```bash
# Deployed and routed: 401 without a session, never 404 or 5xx.
curl -s -o /dev/null -w '%{http_code}\n' \
  https://up-api-edge-stage.<subdomain>.workers.dev/v1/organizations/org_00000000000000000000000000000000/devices
```

`tests/messaging-worker` runs the routes against a real SQLite engine,
including fifty parallel bundle fetches that must never repeat a one-time key.

## Common failures

- **Missing `WIRING_*` secret at deploy**: the infrastructure terraform
  upstream has not applied — check that lane first; within one
  convergence run the DAG guarantees order.
- **Service-binding target missing (Cloudflare 10143)**: the target
  Worker does not exist yet on this account — converge the fleet before
  this lane (the bootstrap's two-pass landing handles first boot).
- **Smoke fails right after a first deploy**: a brand-new workers.dev
  route can 4xx for a few seconds; the lane already retries — persistent
  failure means a real regression.
- **Every route answers 503**: the migration has not applied (check the
  `db-migrate` lane), or a binding is missing (`GET /health` on the Worker
  reports which).
- **Every route answers 404 for a real member**: policy-worker is older than
  `packages/policy-engine` and does not know `organization.messaging.use`.
  Redeploy policy-worker (its `# orun: redeploy` line).
- **`409 identity_key_mismatch` on first run in a new browser**: the member
  already has a device with another identity key. Until device linking
  (UP4), the only way in is `replaceIdentity: true`, which revokes the
  member's other devices in that workspace.
- **A device ran out of one-time keys**: bundles still work (the Kyber
  last-resort key, no EC one-time key). The client tops up below 20; a count
  stuck at 0 means that client is not running.
