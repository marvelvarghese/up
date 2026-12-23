# messaging-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

Its tables arrive with `db-migrate` (migrations `200_messaging_devices_prekeys`,
`201_messaging_conversations`, `202_messaging_device_numbers`). Until they have
applied in an environment, the routes that need them answer 503.

The `Mailbox` Durable Object class is declared in `wrangler.template.jsonc`
(`durable_objects` and `migrations`, repeated per environment because wrangler
inherits neither). The deploy that first carries tag `v1` creates the class;
later deploys see the tag already applied and do nothing. The class list is
changed only by ADDING a migration entry with a new tag (`v2`, …): never edit
or remove an applied one. The class lives in this Worker's own script, so no
placeholder Worker is needed for it (`tooling/deploy/fleet-stubs.mjs` handles
service bindings only).

## Rollback

### A bad deploy

Signs: right after a merge deploys, the send success rate drops, socket
`error` or `abnormal` closes jump, or `/health` degrades
([observability.md](observability.md) has the queries).

1. Confirm it is this deploy and not the network: compare the window before
   and after the deploy's time in the Query Builder, or run
   `wrangler tail … | node tooling/ops/messaging-health.mjs` on both
   environments (stage got the same commit first).
2. Fastest relief, no git involved: roll the Worker back to its previous
   version in the dashboard (Workers & Pages → `up-messaging-worker-<env>` →
   Deployments → the previous version → Rollback), or with
   `pnpm --filter @saas/messaging-worker exec wrangler rollback --name up-messaging-worker-<env>`
   from a machine with the account's credentials. Envelopes and Mailboxes are
   untouched by a rollback: they live in Durable Object storage, not in the
   script.
3. Then make `main` match: revert the offending commit in a pull request. The
   next convergence redeploys the previous desired state; until it does, the
   next merge would redeploy the bad code.
4. Not a fix: a rollback past a change that added a Mailbox migration tag or a
   D1 migration. The class stays (Cloudflare refuses a script that drops it,
   see below), and applied migrations stay applied. Fix forward.

### By revert

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth. Reverting does not drop the tables: a
migration that has applied stays applied.

Reverting to code from before the `Mailbox` class existed is the one revert
that does not deploy cleanly: Cloudflare refuses a script that no longer
exports a Durable Object class it has created, unless the config carries a
`deleted_classes` migration, and that migration deletes every Mailbox's
contents. Fix forward instead.

## Verify

The deploy lane's own verify/smoke is the gate. End-to-end behavior is
exercised through `api-edge` (this Worker has no public URL):

```bash
# Deployed and routed: 401 without a session, never 404 or 5xx.
curl -s -o /dev/null -w '%{http_code}\n' \
  https://up-api-edge-stage.<subdomain>.workers.dev/v1/organizations/org_00000000000000000000000000000000/devices
```

```bash
# The socket route is deployed and routed: 426 for a request that is not an upgrade.
curl -s -o /dev/null -w '%{http_code}\n' \
  https://up-api-edge-stage.<subdomain>.workers.dev/v1/organizations/org_00000000000000000000000000000000/devices/dev_00000000000000000000000000000000/socket
```

`tests/messaging-worker` runs the routes against a real SQLite engine,
including fifty parallel bundle fetches that must never repeat a one-time key,
and runs the real `Mailbox` class over a real SQLite database with a new
instance for every event. It does not run workerd: the socket path was also
exercised by hand under `wrangler dev` (see
`specs/epics/up-messenger/IMPLEMENTATION-STATUS.md`).

## Mailbox backlog

Signs: `backlog` lines with a large `pending` or `oldest_seconds`, or a member
saying messages arrive only after a long delay.

- **One device, large backlog, old envelopes**: the device has been offline.
  Normal: it drains when the device connects. Envelopes older than 30 days
  are dropped by the Mailbox's alarm, and past 10,000 the oldest go first.
  Nothing to do on the server; the member opens Up on that device.
- **Many devices, backlogs growing, deliveries (`delivery` lines) falling**:
  devices are connecting but not acknowledging. Likely a client release that
  cannot decrypt or does not ack: check socket `close` reasons and the
  console's last deploy; roll the console back (its own runbook) if it
  matches.
- **Backlogs growing and sockets not opening** (`socket` `open` falling,
  `refused` rising): look at the refusal reason. `invalid_ticket` in bulk
  means tickets are being minted but not accepted: the edge, this Worker and
  the Mailbox disagree after a partial deploy. Converge all three.
- **A specific device must be cleared** (lost device, a member asks): revoke
  it (`DELETE /devices/{dev}` from another of the member's devices, or the
  console's Linked devices). Revocation deletes that Mailbox's contents.
  There is no tool to read a Mailbox, by design.

## Key exhaustion

Signs: `prekeys_exhausted` lines.

- A session still starts without a one-time prekey: libsignal uses the signed
  prekey and the Kyber last-resort key. Exhaustion weakens forward secrecy
  for the first message of a new session; nothing fails.
- **A few, now and then**: a member's device has been offline while several
  people started chats with them. It tops up below 20 when it next runs.
- **Steady, or in bursts**: someone may be draining keys. Bundle fetches are
  limited to 120 a minute per caller and per account, and 1,200 per
  workspace (`apps/api-edge/src/rate-limit.ts`); look for edge
  `rate limit exceeded` warnings for the `prekey_bundles` family. Each fetch
  needs membership of the workspace, so the drainer is a member: the
  workspace's owner can remove them. Do not raise the limits.
- **Every fetch, every device**: clients are not uploading keys. Check that
  `PUT /devices/{dev}/prekeys` succeeds (not 503: migrations; not 413: a
  client sending more than 200 keys).

## The mesh bridge (up-mesh MS-10)

`POST …/mesh/bridge`: a phone with signal hands over envelopes the offline
mesh carried for other members. Each is checked against its SENDER's mesh
sign key (`messaging_mesh_credentials.sign_key`, sent with the credential
request), the sender's membership of the conversation, and the recipient
hint (the server finds the device; the carrier does not know it). A direct
chat started offline is opened here. The Mailbox stores each once
(`sendKey` = `mesh:` + SHA-256 of the signature), however many phones bridge
it. Results per packet: `delivered`, `refused` (drop it), `retry`.

- Watch: `metric = send`, `road = bridge` (observability.md); audit events
  `mesh.bridged` (counts only).
- Everything refused: the senders' phones have credentials from before
  MS-10 (no sign key); they re-issue within a day while online.

## Mesh signing key (up-mesh)

`MESH_SIGNING_KEY` signs the mesh credentials phones show each other offline
and the revocation lists they gossip. The deploy creates it when the Worker
has none (`tooling/deploy/mesh-signing-key.mjs`, in `preDeployCommand`) and
never replaces one. Without it, `POST …/devices/{dev}/mesh-credential` and
`GET …/mesh/offline-pack` answer 503 `mesh_unavailable` and the app keeps
working online.

- Check by name, per environment: `pnpm exec wrangler secret list --config wrangler.jsonc --env stage` (or `prod`).
- **Do not rotate casually.** A new key makes every credential phones carry
  unverifiable until they are online again. To rotate on purpose: delete the
  secret and redeploy; phones pick up the new key with their next offline pack.

## Which environment a key script writes to

The key scripts take the environment from the lane that runs them
(`ORUN_ENVIRONMENT`; `tooling/deploy/lane-env.mjs`), not from the command. A
command that names a different environment is refused, so the stage lane
cannot write a prod Worker's secret. Each prints the environment it acted on:
`reports-key: REPORTS_KEY exists on stage`. If a deploy log says a key was
"left alone; no environment", the lane did not say which it was and no key
was checked or made: the features behind the keys answer 503 until a deploy
does.

Until 2026-12-23 the commands said `--env prod`, the stage lane ran them as
written, and each new key went to the prod Worker: the stage Worker had no
`MESH_SIGNING_KEY` from 2026-12-15 and no `REPORTS_KEY` on the day it
shipped (bots-worker's `BOT_SECRETS_KEY` likewise, from 2026-12-16). Prod
always had its keys: a key the stage lane wrote there is as good as one the
prod lane would have made, and it is not replaced.

## Reports key (up-safety)

`REPORTS_KEY` seals what a member attaches to a report: their note and the
messages they chose to send the workspace's owners. It is the only message
content this Worker ever stores, and it is never stored readable. The deploy
creates the key when the Worker has none (`tooling/deploy/reports-key.mjs`,
in `preDeployCommand`) and never replaces one. Without it, `POST …/reports`
answers 503 and nothing else is affected.

- Check by name, per environment: `pnpm exec wrangler secret list --config wrangler.jsonc --env stage` (or `prod`).
- **Do not rotate.** A new key makes the text of every stored report
  unreadable (owners then see the report without its text, marked as such).
  Reports are swept after 90 days, so a key that must be replaced can be
  replaced then with nothing lost.

## Calls: the relay (up-calls)

A call's media goes directly between two devices where the network allows.
Where it does not, it needs a relay: Cloudflare Realtime TURN.
`POST …/calls/relay-credentials` hands a member's device short-lived (two
hour) credentials for it. **Until the owner sets the TURN key, the route
answers `relay: "not_configured"`**, calls connect only on a direct path, and
the app says so when one cannot.

To turn the relay on, once per environment (a separate key per environment
keeps stage's use out of prod's numbers):

1. Create a TURN key: Cloudflare dashboard → Realtime → TURN → Create, or
   `npx cf realtime turn keys create --name up-stage`. It shows a key id and,
   once only, the key's secret.
2. Set both on the Worker. Neither value goes in a file, a commit or a chat:
   ```bash
   cd apps/messaging-worker
   pnpm exec wrangler secret put TURN_KEY_ID --name up-messaging-worker-stage
   pnpm exec wrangler secret put TURN_KEY_API_TOKEN --name up-messaging-worker-stage
   ```
   (`TURN_KEY_API_TOKEN` is the key's secret; the names are the ones
   Cloudflare's documentation uses.) No deploy is needed.
3. Check, signed in as a member: the route now answers `relay: "ok"` with
   `turn:` and `turns:` entries. Check by name that both are set:
   `pnpm exec wrangler secret list --name up-messaging-worker-stage`.

- **`relay: "unavailable"`**: a key is set but Cloudflare did not answer with
  credentials. One of the two secrets is wrong or the key was deleted; set
  both again from a new key. Calls keep working on direct paths meanwhile.
- **Rotate**: create a new key, set both secrets, and delete the old key
  after two hours (credentials minted from it last that long).
- **Abuse**: total relay use is in the dashboard's TURN analytics. Up sends
  no per-member identifier with a credential, on purpose, so use cannot be
  attributed to a member from there; a credential can be revoked by its
  username if one is known. The route is limited to 60 requests a minute per
  session at the edge.
- Nothing about a call is stored or logged by this Worker: there is no call
  table and no call audit event to look at, by design.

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
- **Sends answer `409 device_list_mismatch`**: working as designed. The body
  lists the devices to encrypt to; the client fetches bundles for the missing
  ones, drops the extra ones and sends again.
- **Sends answer 503 although everything is deployed**: membership-worker
  could not be asked about a member of the conversation. A send never guesses
  who is still in the workspace; it is retried.
- **Sends answer `502 delivery_incomplete`**: a recipient's Mailbox could not
  be reached twice. `details.failed` names the devices. The client sends
  again.
- **A socket upgrade answers 401**: the ticket is older than thirty seconds,
  was already used, was minted for another device, or the device was revoked
  or its owner removed in between. The client asks for a new ticket.
- **A socket upgrade answers 403**: the page's `Origin` is not one of the
  console's (`apps/api-edge/src/cors.ts`).
- **`DELETE /devices/{dev}` answers 503**: the device IS revoked (no send can
  reach it any more) but its Mailbox could not be told. Repeat the call; it is
  idempotent and asks the Mailbox again.
- **A device stopped receiving after a long absence**: envelopes older than
  thirty days are dropped by the Mailbox's alarm, and a Mailbox keeps at most
  10,000.
- **`409 device_numbers_exhausted`**: the member has registered 127 devices in
  that workspace. Numbers are never reused; there is no way to free one.
- **`POST /status` answers `409 status_limit_reached`**: the member has 30
  live Status items in this workspace. One expires 24 hours after it was
  posted, or the member deletes one.
- **`POST /status` answers `403 author_device_invalid`**: `authorDeviceId` is
  not one of the caller's active devices in this workspace (revoked, another
  member's, another workspace's).
- **A Status item answers 404 to a member**: it has expired (24 hours), its
  author deleted it, or its author has left the workspace. Expired items are
  never served, whether or not the cron has deleted them yet.
- **Expired Status rows linger**: the Cron Trigger (`*/10 * * * *`) is not
  running. Check the Worker's triggers in the dashboard; posting and listing
  also delete their own workspace's expired rows.
