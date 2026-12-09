# up-messenger (UP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| UP0 — the spec | | |
| UP1 — the crypto core | | |
| UP2 — devices and keys | Server half built (UP-3): `apps/messaging-worker`, migration 200, the six routes, solo mode off. Not done until the client first-run flow lands (a separate task that follows) and the migration has applied on stage and prod | UP-3 |
| UP3 — one-to-one messages | | |
| UP4 — groups and a second device | | |
| UP5 — attachments and push | | |
| UP6 — the chat feels finished | | |

## UP2 — devices and keys: the server half (UP-3)

What the task built. The client half (the first-run flow that generates an
identity and registers a device after sign-in, and the top-up below 20 keys)
is a separate task that follows; until it lands, nothing calls these routes
except tests.

- **`apps/messaging-worker`** — a bounded-context Worker behind the edge. It
  stores devices and public prekeys and hands out prekey bundles. It does not
  link libsignal: a key is base64 text whose decoded length and type byte it
  checks and nothing more.
- **Migration `200_messaging_devices_prekeys`** — `messaging_devices` and
  `messaging_prekeys`, with `packages/db/src/messaging` as their repository.
- **Routes**, all under `/v1/organizations/{org}`:
  `POST /devices`, `GET /devices`, `DELETE /devices/{dev}`,
  `PUT /devices/{dev}/prekeys`, `GET /devices/{dev}/prekeys/count`,
  `GET /members/{user}/prekey-bundles`. Wire types in
  `packages/contracts/src/messaging.ts`, client in `packages/sdk/src/messaging.ts`.
- **The one-time-key rule** — one `UPDATE … SET consumed_at … WHERE rowid IN
  (SELECT MIN(rowid) … GROUP BY device_id, kind) RETURNING …` per fetch, for
  all of a member's active devices at once. `tests/messaging-worker` fetches a
  bundle fifty times in parallel against a device with 30 EC and 20 Kyber
  one-time keys: 30 distinct EC keys and 20 distinct Kyber keys come back,
  none twice, and the other 30 fetches fall back to the last-resort Kyber key.
  A negative control in the same file shows the harness catching a
  read-then-write consume.
- **Workspace isolation** — a bundle fetch for a member of another workspace,
  for a removed member, for an unknown id, and by a non-member all answer the
  same 404 and consume nothing.
- **Authorization** — the baseline's: membership facts from membership-worker,
  a decision from policy-worker on a new action, `organization.messaging.use`,
  which every organization role holds. API keys are refused (403): devices
  belong to people.
- **Rate limit** — bundle fetches have their own family on the edge's durable
  limiter, 60 a minute per caller, because the fetch spends keys.
- **Audit** — `device.registered` and `device.revoked` in the events tables,
  category `messaging`, ids and counts only.
- **Solo mode off** — `SOLO_MODE` is `"false"` in api-edge, identity-worker and
  membership-worker for every environment, and the console's build default
  (`NEXT_PUBLIC_SOLO_MODE`) is `"false"`. Members and invitations are served
  again, so a workspace owner can invite a member through the existing API.
  The console now shows the baseline's multi-tenant navigation (organization
  list and switcher; Projects, Usage & quota, Settings; Members, Invitations,
  API keys, Webhooks, Integrations and Audit under Settings). It is left as it
  is: the messenger UI replaces it in UP3.

Verified where it could be before a merge: the suites above, and the real
router run against a local D1 (workerd's SQLite, through `wrangler dev`),
where registration with 200 + 200 keys, rotation, the conflict rollback and
the fifty parallel fetches behaved as they do on `node:sqlite`. Not verified:
anything on stage or prod. The merge applies the migration and deploys the
Worker; the done-when lines about stage and prod are true only after that.

### Things the next tasks should know

- **A new browser cannot join an existing identity yet.** Until device linking
  (UP4), a member's second browser has a different identity key and is refused
  (`409 identity_key_mismatch`) unless it sends `replaceIdentity: true`, which
  revokes the member's other devices in that workspace. The first-run flow has
  to offer that choice in plain words.
- **A member fetching their own bundles spends a one-time key of the device
  that is asking.** The server does not know which device a session belongs
  to. Harmless with one device; UP4 should let the caller name its own device
  so it is skipped.
- **The free plan caps a workspace at five members** (active plus pending
  invitations: `limit.members`), and an account at one workspace
  (`limit.organizations`). Both are the baseline's billing rules, untouched
  here; a closed group larger than five needs a plan decision.
- **Invitation email does not deliver on prod yet.** Creating an invitation
  works; the email is sent from the placeholder domain until a real one is
  verified (ai/context/operations.md, "Setting the domain later"). Stage
  answers with the invitation token in the response (`DEBUG_DELIVERY`).
- **Sixty bundle fetches a minute per caller** is tight for the first message
  to a large group (one fetch per recipient). UP4 should either batch the
  fetch or raise the cap with the group size in mind.
- **Consumed one-time keys keep their row** (`consumed_at`), so a key id can
  never be uploaded twice. Nothing prunes them yet.

## Departures from the design

UP2 (server half, UP-3):

- **Keys are base64 text, not blobs.** `identity_key`, `public_key` and
  `signature` are `TEXT` holding the standard padded base64 the API carries.
  The repository's D1 executor binds JavaScript primitives only, and the
  server never decodes a key anyway. The validator accepts exactly one
  spelling of a key (canonical base64), so comparing identity keys as text is
  comparing them as bytes. Cost: a third more storage per key.
- **`device.id` is a UUID in the table and `dev_<32 hex>` on the wire**, like
  every other id in the baseline, rather than the `dev_…` text itself.
- **`device.user_id` is the member's subject id (`usr_…`) as text**, the value
  membership uses for a member, not a bare uuid. `{user}` in the bundle route
  is that same id.
- **`prekey` gained `created_at`**, and `last_seen_at` is set at registration
  and at each prekey upload rather than on every request.
- **One route more than §2 lists**: `GET /devices/{dev}/prekeys/count`, which
  the client needs for the "top up below 20" rule in the plan.
- **`PUT …/prekeys` also rotates the Kyber last-resort key**, not only the
  signed prekey.
- **The bundle response carries the member's device ids** beside the bundles,
  so a sender knows the full device set (the UP3 send rule needs it).
- **One identity key per member is enforced at registration**
  (`409 identity_key_mismatch`, `replaceIdentity`). The design leaves a second
  device to UP4's linking and says nothing about refusing one before then.
- **A member may hold at most ten active devices per workspace**
  (`409 device_limit_reached`). Not in the design; it bounds a bundle response.
- **Revoking a device deletes its prekeys.** The device row stays with
  `revoked_at`, as designed; its public keys have no further use.
- **A reused one-time key id is refused** (`409 prekey_id_conflict`) and the
  whole upload is rolled back, rather than silently ignored.
- **The audit append is best-effort.** D1 cannot put the device write and the
  event in one transaction, and failing a registration that succeeded would
  make the browser register twice. A lost entry is logged, ids only.
- **API keys cannot use messaging** (403). The design says "a session"; the
  edge also authenticates API keys, so the Worker refuses them itself.
