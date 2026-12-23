# api-edge — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/api-edge`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `projects-worker`, `events-worker`, `config-worker`, `webhooks-worker`, `billing-worker`, `integrations-worker`, `identity-worker`, `membership-worker`, `metering-worker`, `notifications-worker`, `messaging-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`, `WIRING_CLOUDFLARE_KV_STAGE`, `WIRING_CLOUDFLARE_KV_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).

## Link previews: the one place the edge fetches a stranger's address

`src/link-preview-facade.ts` and `src/link-preview.ts` (up-media MD-5).
`POST /v1/link-preview` and `POST /v1/link-preview/image` are answered by the
edge itself, for a signed-in person, so that their browser never contacts
the site a link points to. No worker is behind them and nothing is stored.

- **The address is in the body**, never in a path or a query, so it is in no
  request line. Nothing in these two files logs, and no error repeats the
  address: the answers are "not allowed" (400), "nothing to show" (200 with
  `preview: null`, or 404 for a picture), or the preview.
- **What is refused before anything is sent:** anything but `http:` and
  `https:`; a port other than the scheme's own; a user or password in the
  address; a host that is an address literal in any spelling, or a local
  name (`isPublicHostname`, shared with bots-worker's webhook check in
  `@saas/contracts/public-url`); the edge's own host.
- **Then the name is looked up** over DNS-over-HTTPS (`cloudflare-dns.com`),
  and if any of its addresses is private, loopback, link-local (the cloud
  metadata address is one), carrier-grade NAT, unique-local or otherwise not
  public, nothing is fetched (`isPublicAddress`). A failed lookup fetches
  nothing. This narrows, but cannot close, the gap between the lookup and
  the connection; Cloudflare's network not routing to private space is the
  second line.
- **Redirects** are followed by hand, at most three, each new address through
  all of the above.
- **Caps:** five seconds for everything; 512 KiB of a page read; a picture
  over 2 MiB, or one that is not JPEG, PNG, WebP, GIF or AVIF, is not handed
  on. A picture is served `nosniff`, `no-store`, sandboxed, as an attachment.
- **Rate limits:** the `link_preview` family (60 a minute per session token,
  before authentication) and a per-account bucket (60 a minute, after), so
  several sessions of one account share one cap on what they can make the
  edge fetch.
- **Not in the idempotency store**, which would keep the answer.

## The messenger's routes

`src/messaging-facade.ts` forwards devices, prekeys, bundles, conversations,
sends, socket tickets and acks to `messaging-worker` with the resolved actor.
Bodies (public keys, ciphertext) pass through as streams; the edge reads and
logs none of them. Three things here are not the baseline's:

- **The device socket** (`GET …/devices/{dev}/socket`) is a WebSocket upgrade
  with no session: a browser cannot put `Authorization` on a WebSocket. The
  edge checks the `Origin` against the console's, forwards only the
  `Sec-WebSocket-Protocol` header (which carries a single-use ticket), drops
  the query string, and returns the worker's `101` response untouched. The
  Worker's entry skips CORS decoration for a `101`: rebuilding that response
  would drop the socket.
- **Per-account rate limits.** The baseline's identity bucket is keyed on the
  session token and consumed before the token is resolved. Bundle fetches (60
  a minute) and sends (600 a minute) also consume a bucket keyed on the
  account, after authentication, so several sessions of one account share one
  budget (`ACCOUNT_LIMITS` in `src/rate-limit.ts`).
- **A `429` is never written to the idempotency store** (`src/idempotency.ts`),
  and a socket ticket is not either: its route bypasses the store.

UP7 (task UP-9) added:

- **Status** (`/v1/organizations/{org}/status`, `…/status/{id}`) to
  `messaging-worker`, under the `status` family (240 a minute per session,
  2400 per workspace). Ciphertext in, ciphertext out.
- **Profile photos.** `PUT|GET|DELETE /v1/auth/profile/photo` go to
  `identity-worker` like the rest of `/v1/auth/profile` (the raw image body is
  forwarded as a stream; family `profile_photo`, 30 a minute).
  `GET /v1/organizations/{org}/members/{user}/photo` goes through the org
  facade with the resolved actor, but to `identity-worker`, not membership
  (family `photos`, 600 a minute per session, 6000 per workspace). Both forward
  `If-None-Match`; the bytes and `ETag`/`Cache-Control` come back untouched.
- **CORS** allows the `If-None-Match` request header and exposes `ETag`.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
