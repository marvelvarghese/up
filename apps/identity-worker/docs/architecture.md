# identity-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/identity-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `policy-worker`, `membership-worker`, `notifications-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).

## Profiles: the about line and the photo (up-messenger UP7)

NEITHER IS END-TO-END ENCRYPTED, by decision (risk UP-N in the epic): like
WhatsApp, the server stores them and shows them to every member of a
workspace the person belongs to.

- **About line** — `identity_users.about` (migration 230): plain text on one
  line, at most 140 characters (code points) after trimming, `""` by default.
  Set with `PATCH /v1/auth/profile` `{ about }`; returned by the profile, the
  session and the internal batch lookup.
- **Photo** — `identity_profile_photos` (migration 230), one row per person:
  the bytes as base64 text, the type, the size and a version (32 hex of the
  SHA-256 of the bytes). In D1, not R2: the deploy credentials cannot reach R2
  (risk UP-G) and a photo is at most 64 KiB.
  - `PUT /v1/auth/profile/photo`: the raw image as the body, `Content-Type`
    `image/webp` or `image/jpeg`. The body is read with a 64 KiB cap (413
    past it, without buffering the rest). The magic bytes must say the same
    type as the header (JPEG `FF D8 FF`; WebP `RIFF` + a length covering the
    file exactly + `WEBP` + a `VP8`/`VP8L`/`VP8X` chunk); anything else, a PNG
    renamed as WebP included, is 415. Squareness is the client's job: nothing
    is decoded here.
  - `DELETE /v1/auth/profile/photo`; `GET /v1/auth/profile/photo` (the
    person's own, for settings).
  - `GET /v1/organizations/{org}/members/{user}/photo?v=<version>`: a
    member's photo, for another member of THAT workspace. One call to
    membership-worker's `POST /v1/internal/membership/active-members` asks
    about both people at once; then the policy decision on the caller's facts
    (`organization.directory.read`, the directory's own action); then one
    primary-key read. A stranger, a member of another workspace, someone who
    has left, or a photo of someone who has left: 404, the same answer as no
    photo. The workspace is in the path so that check is one indexed lookup,
    instead of intersecting every workspace of two people.
  - **Caching**: `Cache-Control: private` always. When `v` is the current
    version (every URL the API hands out carries it), `max-age=86400,
    immutable`; otherwise `no-cache`. `ETag` is the version, so a
    revalidation is a 304. Also `X-Content-Type-Options: nosniff` and
    `Content-Security-Policy: default-src 'none'; sandbox`.
- **The batch lookup** (`POST /v1/internal/identity/users/batch`) now answers
  `about` and `photo: { url, version } | null`. The URL is per workspace, so
  `photo` is filled in only when the request names the workspace (`orgId`);
  membership-worker's directory does.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
