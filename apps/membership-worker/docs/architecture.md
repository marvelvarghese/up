# membership-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/membership-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `policy-worker`, `billing-worker`, `identity-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.

## Internal routes for the messenger

- **`POST /v1/internal/membership/active-members`** (up-messenger UP-9) —
  `{ orgId (uuid), subjectIds }` → `{ members: [{ subjectId, memberships }] }`:
  which of these subjects are ACTIVE members of the workspace (an active member
  row and a live organization-scoped role), each with every live role as
  policy facts. Absent means not a member. One SQL statement for any number of
  ids (they travel as one JSON parameter; D1 refuses more than 100 bound ones);
  at most 500 ids a call. Service binding only: the edge routes nothing under
  `/v1/internal/`, and the Worker refuses a request on a `workers.dev`
  hostname. Callers: messaging-worker's send and Status routes (which made one
  `authorization-context` call per member before), and identity-worker's
  member photo route.
- **The directory** (`GET …/directory`) passes its workspace to identity's
  batch lookup and answers `about` and `photo: { url, version } | null` for
  each member (UP7).
- **The admin members list** (`GET …/members`) looks up a page's roles with
  one JSON parameter too. Its old `IN ($2, …)` list bound 101 parameters for a
  page of 100 and failed on D1 (fixed in UP-9).

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
