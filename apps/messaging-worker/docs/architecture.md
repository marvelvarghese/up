# messaging-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/messaging-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `membership-worker`, `policy-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).
- No secrets. Everything this Worker stores is public key material.

## Data

Two tables, created by migration `200_messaging_devices_prekeys` and reached
only through `packages/db/src/messaging`:

- **`messaging_devices`** — one row per registered browser: workspace, member,
  libsignal registration id, public identity key, name, `revoked_at`.
- **`messaging_prekeys`** — the device's public prekeys by kind: `signed` and
  `kyber_last_resort` (one current key each), `one_time` and `kyber_one_time`
  (each handed out at most once; `consumed_at` records when).

Key material is stored as the base64 text the API carries. The Worker checks
its decoded length and type byte (`src/validation.ts`) and never decodes it
further.

## The rules that carry the security model

- **A one-time prekey is consumed by the statement that reads it.** The bundle
  fetch runs one `UPDATE … SET consumed_at … WHERE rowid IN (SELECT MIN(rowid)
  … GROUP BY device_id, kind) RETURNING …` for all of a member's active
  devices (`CONSUME_ONE_TIME_PREKEYS_SQL`). There is no read-then-write, so two
  senders can never receive the same key. When a device has none left, the
  bundle carries no EC one-time key and falls back to the Kyber last-resort
  key (`kyberPreKey.lastResort: true`).
- **One identity key per member.** The insert that creates a device is a
  single statement that refuses when the member already has an active device
  with a different identity key (`409 identity_key_mismatch`), so two racing
  registrations cannot both pass. `replaceIdentity: true` revokes the member's
  other devices in the same atomic batch.
- **A member of another workspace is nobody.** The bundle route asks
  membership-worker whether `{user}` holds a live role in `{org}`; a no, an
  unknown id and a non-member caller all answer the same 404.
- **Only the owner touches a device.** Every device statement is scoped by
  workspace, member and device id together; someone else's device id is a 404.
- **Nothing is logged.** No handler logs a request body, and repository errors
  never carry the driver's message.

Authorization is the baseline's: api-edge resolves the session and forwards
the actor; this Worker fetches the actor's membership facts from
membership-worker and asks policy-worker for `organization.messaging.use`,
which every organization role holds.

Bundle fetches are rate-limited at the edge (`prekey_bundles` in
`apps/api-edge/src/rate-limit.ts`): 60 a minute per caller, on the durable
limiter, because that fetch is the one that could drain a member's keys.

## Events

`device.registered` and `device.revoked` are appended to the events tables
with an audit entry (category `messaging`). The payload holds ids, counts and
flags, never a key. The append is best-effort after the device write: D1
cannot join the two in one transaction, and failing a registration that
succeeded would make the browser register twice.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
