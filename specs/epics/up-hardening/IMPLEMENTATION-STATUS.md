# up-hardening (HD) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the epic's README.

| Task | State | PR |
|---|---|---|
| HD-1 — strict CSP, integrity, build provenance | Merged | #23 |
| HD-2 — Firefox, Safari, mobile browsers | Merged; CI runs the suite on five engines | #24 |
| HD-3 — threat model, review, abuse limits | Merged; tests only, no runtime change | #25 |
| HD-4 — observability and runbooks | Merged | #26 |
| HD-5 — sign-in codes and limits before sign-in | Merged | #72 |
| HD-6 — CI runs the unit tests | Merged | #79 |
| HD-7 — patched web framework and dependencies | Merged | #82 |
| HD-8 — removal from a workspace ends messaging | Merged | #89 |
| HD-9a — retention that matches the published policy | Merged | #92 |
| HD-9b — caps on stored keys, waiting mail and bot use | Merged | #98 |
| HD-10 — the client keeps what it receives; phone camera and backups | In review | — |

## HD-1 — strict CSP, integrity and build provenance

**What shipped**

- `apps/web-console-next/src/middleware.ts` gives every page response a
  Content-Security-Policy built by `src/lib/csp.ts`, with a nonce made fresh
  for the request (128 bits). Next puts the nonce on the scripts it renders;
  the root layout puts it on its own inline script and next-themes' script;
  `get-nonce` hands it to the scroll lock behind every dialog, which inserts
  a `<style>`.

  ```
  default-src 'self';
  script-src 'self' 'nonce-…' 'strict-dynamic' 'wasm-unsafe-eval';
  style-src 'self' 'nonce-…'; style-src-attr 'unsafe-inline';
  img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self';
  connect-src 'self' https://<api edge> wss://<api edge>;
  worker-src 'self' blob:; manifest-src 'self';
  object-src 'none'; base-uri 'none'; form-action 'self';
  frame-ancestors 'none'; frame-src 'none'; upgrade-insecure-requests
  ```

  Plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, and a
  `Permissions-Policy` that allows only the microphone (voice notes) and,
  since HD-10, the camera (the scanner that links a device), for this
  origin.
- Build provenance: `scripts/build-hashes.mjs` runs at the end of the
  component's build (`console-artifact.mjs build`, whether it built or
  fetched a prebuilt console). It hashes every file in `.open-next/assets/`,
  writes `/up-build.json` (commit, per-file SHA-256, and one digest over the
  sorted list) and prints the digest and the full list to the job summary of
  the run that deploys it.
- Settings → About → Integrity → "Check this build": fetches
  `/up-build.json`, checks the list against its own digest, hashes every
  `/_next/static/` script and stylesheet the page loaded, and says how many
  match and shows the digest to compare with the public run, or with a
  rebuild of the commit.

**Verified**

- The whole Playwright suite (33 tests: sign-in, first run, chat both ways,
  groups, device linking, Status, photos) passes under the policy, with every
  console error, CSP violations included, failing a test. A new
  `e2e/csp.spec.ts` checks the header on every page, a different nonce per
  response, the nonce on every inline script, and a two-member chat with no
  violation.
- The OpenNext build bundles the middleware; served by `wrangler dev`, the
  login page carries the policy and the nonces and logs nothing.
- Unit tests: `tests/web-console-next/src/up/hardening-csp.test.ts`.

**Departures**

- `style-src-attr 'unsafe-inline'`. Server-rendered HTML carries `style="…"`
  attributes (a sender's colour, an image box's size), and React does not
  re-apply attributes when it hydrates, so refusing them would leave the
  first paint unstyled. Style attributes cannot run code. Scripts and
  `<style>` elements have no `'unsafe-inline'`; the contract's "no
  unsafe-inline" holds for both. Removing this needs every server-rendered
  `style` prop moved to classes or CSS variables set after hydration.
- `'wasm-unsafe-eval'` is in `script-src`: libsignal is WebAssembly and the
  browser needs it to compile the module. It does not allow JavaScript eval.
- The digest proves what this origin served matches what CI hashed for that
  commit. It does not prove the server side (the Worker) is unmodified; that
  rests on the deploy pipeline.

**Not yet verified**

- Safari and Firefox under the policy: HD-2 adds those browsers to CI.
- The CI job summary on the deploy run, and "Check this build" on stage:
  need the merge.

## HD-2 — Firefox, Safari and phone browsers

**What shipped**

- **Five engines in CI.** `tests/web-console-next/playwright.config.ts` adds
  firefox, webkit, mobile-chrome (Pixel 7) and mobile-safari (iPhone 14)
  next to chromium, chosen with `UP_E2E_BROWSERS`. The messenger workflow
  runs one job per engine, each with its own trace artifact; the Chromium
  job keeps its old name.
- **A Firefox bug, fixed in the product.** Opening the keys waited for
  `navigator.storage.persist()`. Firefox asks the person before granting
  persistent storage and settles that promise only when they answer, so
  anyone who ignored the prompt stayed on "Opening your keys…".
  `requestPersistentStorage` now waits at most 1.5 s and otherwise carries on
  as "not persisted"; the first-run notice already has wording for that.
- **A lost message, fixed in the crypto core.** Decrypting advances the
  ratchet, and the crypto worker writes that state before it answers. A tab
  closed (or a store write that failed) between that and the page storing
  the message left it unacknowledged; the server delivered it again,
  libsignal called it a duplicate, and the client dropped it without a trace.
  `decrypt` and `groupDecrypt` now take `holdAs` (the envelope id): the
  worker seals the plaintext into a new `held` object store in the same
  IndexedDB transaction as the advanced state (`up-crypto` database v2), and
  a redelivered duplicate answers with it. The messenger releases it once the
  message is stored; anything never released is pruned after 30 days, the
  Mailbox's own limit. The sender-key message inside a group's first envelope
  is held as `<envelope>:inner`. Found by the WebKit run of the
  device-linking test, which reloads right after a send; it happens in every
  browser. `messaging.test.ts` reproduces it (fails on the old code); the
  older test that wiped the fake's sessions to get past the duplicate now
  keeps them. Not covered by a test: the worker's IndexedDB write itself
  (there is no IndexedDB in the unit tests; the e2e suites run it).
- **A lost unread count, fixed in the product.** Opening Up with messages
  waiting, the conversation list could come back while a message was being
  stored. `syncConversations` had read the conversation before the fetch and
  wrote its copy back afterwards, wiping that message's unread count and
  preview. It now merges inside the queue that stores messages
  (`tests/web-console-next/src/up/sync-race.test.ts` fails on the old code).
  It happened about 1 run in 10 on WebKit; any slow device could hit it.
- **Uploads send bytes, not a Blob.** The server receives the same thing, but
  Playwright's WebKit does not expose a `Blob` request body, so the e2e fake
  received an empty upload.
- **A WebKit refusal under HD-1's policy.** next-themes'
  `disableTransitionOnChange` injects a `<style>` on every theme change.
  WebKit refused it even with the nonce on it, so the option is gone: a
  theme switch now shows a short colour transition.
- **Test fixes, not product changes** (Playwright's WebKit, not Safari):
  - The WebKit projects run with service workers blocked. Once the app's
    worker is registered, WebKit sends the page's requests past Playwright's
    routing, to the real stage API. Up's worker only handles push.
  - The fakes let `blob:` URLs through; WebKit routes them, and with an empty
    hostname they were aborted, so pictures never loaded.
  - `e2e/engine-noise.ts` ignores two kinds of message, and only those:
    Playwright's own screenshot style, which WebKit refuses under the policy,
    during a screenshot; and a load cancelled by navigation ("… due to access
    control checks"). Real CORS failures read the same, so this relies on
    every spec going on to show the page working.
  - The resend countdown pauses the test clock; the prekey top-up polls the
    mock's count.
  - The profile-photo cache check is skipped on WebKit: Playwright's WebKit
    contexts are ephemeral and lose Cache API contents on navigation. Safari
    with a real profile keeps them; not tested here.
  - The fakes read `Authorization` with `headerValue()`. In WebKit
    `request.headers()` can leave it out, so they answered 401 and the app
    signed out.
  - The device-name check accepts "Chrome on Android" and "Safari on
    iPhone".
  - The settings menu's profile line had the About page's test id.

**Departures**

- No real devices: phones are Playwright's emulation, i.e. Chromium and
  WebKit at phone size with touch. Push on iOS needs the PWA added to the
  home screen and was not tried on a phone.
- Theme switches animate (see above).

, route review and abuse limits

**What shipped**

- `specs/epics/up-hardening/threat-model.md`: assets (A1–A11), actors
  (T1–T8), each threat with its mitigation and the test that holds it, the
  limits table, and eight residual risks.
- `tests/messaging-worker/src/route-authorization.test.ts`: every route of
  the messaging worker refuses a request with no actor (401) and a signed-in
  non-member (never 2xx, never 5xx, no ids in the answer); the socket upgrade
  refuses a missing or unknown ticket. It reads `router.ts` and fails when a
  route is added without a row.
- `tests/api-edge/src/hardening-limits.test.ts`:
  - every messaging route at the edge answers 401 without a session and
    forwards nothing; the socket upgrade forwards no identity, no bearer and
    no query string; it too fails on a new, unlisted route;
  - every other route family at the edge (workspaces, members, photos,
    directory, invitations, API keys, projects, audit, notifications,
    webhooks, integrations, billing, usage, config, session) answers 401 or
    404 without a session and calls no worker but identity;
  - the limits table in the threat model equals `rate-limit.ts`, family by
    family, account caps included;
  - sends, prekey bundles, Status posts and attachment uploads each answer
    429 one request past their per-caller budget, and stop forwarding.

**Verified**: both new suites pass (54 and 67 tests); the fleet-exposure
guard still passes; `pnpm typecheck` and `pnpm lint` pass. The 12 api-edge
failures in `auth-`, `org-` and `project-facade` read a rendered
`wrangler.jsonc` and fail on `main` the same way.

**Departures**: none from the contract. The review found no route without
an authorization check, so no runtime code changed. The device socket is
the one route with no session, by design; the threat model records it and
the tests hold it.
## HD-4 — observability and runbooks

**What shipped**

- `apps/messaging-worker/src/metrics.ts`: one content-free JSON line per
  event (`msg: "metric"`): `send` (outcome, kind, envelopes, live, fan-out
  ms), `delivery` (acked, latency from send to acknowledgement), `socket`
  (open, refused, close with code, error), `backlog` (pending and oldest age
  when a device connects) and `prekeys_exhausted`. Labels come from closed
  lists and anything else is dropped, so no id and no ciphertext can be
  logged.
- Emitted from the send handler and router, the Mailbox (acks, socket
  life, backlog) and the bundle fetch.
- Workers Logs on, unsampled, for the messaging worker in every environment
  (`wrangler.template.jsonc`).
- `apps/messaging-worker/docs/observability.md`: what each line holds, a live
  summary per environment (`wrangler tail … | tooling/ops/messaging-health.mjs`),
  and the Query Builder queries for send success rate, delivery latency,
  socket errors, backlog and key exhaustion over time.
- `apps/messaging-worker/docs/runbook.md`: new sections on mailbox backlog,
  key exhaustion, and rolling back a bad deploy (dashboard or
  `wrangler rollback`, then a revert on `main`).

**Verified**: messaging-worker tests pass, including a check that, across the
whole message exchange in `no-plaintext.test.ts`, no log line carries message
bytes and no metric line carries an id. Also covered: unit tests of the
line filter and of the summary script, and a config test that Workers Logs
stays on.

**Departures**

- "Dashboards" are saved Query Builder queries plus a terminal summary, not a
  hosted dashboard. Workers Logs is what the account has, and nothing else
  reads it.
- Sends the edge refuses (no session, 429) never reach this Worker and are
  not in `send`; the edge's existing rate-limit warnings cover 429s.

**Not yet verified**: metric lines in the stage and prod logs, and the Query
Builder queries against real data. Both need the merge to deploy.

## HD-5 — sign-in codes expire and lock; limits that hold before sign-in

From the audit of 2026-12-23. The rules below live in SQL statements and
are tested against SQLite with every migration applied, not against an
in-memory repository.

**What shipped**

- **Emailed codes** (`packages/db/src/identity/repository.ts`
  `consumeLoginChallenge`): one conditional `UPDATE` touches the challenge
  only while it is unused, unexpired and under five tries, and on that row
  either consumes it (right code) or counts a wrong try. Migration
  `340_identity_code_attempts` adds `identity_login_challenges.attempts`.
  After five wrong tries the right code is refused too ("Too many wrong
  codes. Ask for a new one", 422).
- **Texted codes** (`packages/db/src/identity/phone.ts`,
  `apps/identity-worker/src/services/phone.ts`): the challenge is created by
  one `INSERT … SELECT … WHERE` that holds the resend timer, the per-number
  windows and the per-address window; a try at a code is one conditional
  `UPDATE` that counts a wrong code only while the challenge is live and
  under its tries. The reads that used to decide now only choose the message.
- **A daily budget for texts** across every number: `SMS_DAILY_BUDGET` on
  identity-worker (1000 in every environment's template; 1000 when unset).
  Past it, a request for a text answers 503 `sms_unavailable` and records a
  `phone.challenge.refused` security event with outcome `daily_budget`.
  Codes that are not texted (test numbers, debug delivery) are not held to it.
- **Limits before sign-in** (`apps/api-edge/src/rate-limit.ts`):
  - sign-in start/complete, phone start/verify, the OAuth routes and
    `/v1/auth/methods` are counted on the client address whatever
    `Authorization` header is sent, and that header is no longer forwarded to
    identity on them;
  - a client address is the IPv4 address or the /64 of an IPv6 one;
  - per-target buckets, per ten minutes: 5 codes to one email, 5 to one
    number, 10 tries at one challenge. The bucket's name is a hash;
  - auth routes that take a bearer also count the client address (120/min);
  - a bearer the edge has not seen resolve is counted per client address
    (600/min) in `resolveActor`, before identity is asked;
  - a sign-in body is at most 4 KiB.
- **The Bot API** (`/bot<token>/<method>`) is limited per client address and
  per bot (1200/min each, durable whether GET or POST), and refuses in the
  Bot API's own shape (`error_code: 429`, `parameters.retry_after`).
- **The idempotency store** (`apps/api-edge/src/idempotency.ts`): the key is
  `idem:v2:<workspace>:<sha256(route, key, caller, body)>`; no bearer, or a
  body over 1 MiB, means nothing is stored or replayed; a stored answer goes
  back only while the bearer still resolves; 401 and 403 are never stored;
  routes whose answer carries a credential are never stored
  (`isCredentialRoute`: everything under `/v1/auth/`, bot creation and token
  rotation, API keys, config secrets, device links, socket tickets, mesh
  credentials, invitations, webhook endpoints). Entries under the old
  `idem:v1:` prefix are no longer read and expire within a day.
- **OAuth return targets** (`apps/identity-worker/src/oauth/config.ts`): in
  prod, only `OAUTH_ALLOWED_CONSOLE_ORIGINS` and the native apps' own origins
  (`https://localhost` for Android, `capacitor://localhost` for iOS, exact,
  no port). A developer's localhost is accepted in every other environment.

**Verified**

- `tests/identity-worker/src/login-codes.test.ts` (18 tests, SQLite):
  expiry to the millisecond, five tries, a hundred parallel wrong codes get
  five tries between them, one text for twenty parallel requests, the
  per-address limit under forty parallel numbers, the daily budget, the
  return targets. The expiry tests fail when the `expires_at` condition is
  taken out of the statement.
- `tests/api-edge/src/hardening-preauth.test.ts` (28 tests): address keys,
  each sign-in route under a different bearer per request, the /64 rule, each
  per-target bucket from a fresh address per request, the unresolved-bearer
  gate, the Bot API's two buckets and its refusal.
- `tests/api-edge/src/idempotency-replay.test.ts` rewritten (38 tests) for
  the caller and body binding, the statuses and routes that are never
  stored, and a bearer that no longer resolves.
- `tests/api-edge/src/hardening-limits.test.ts` holds §4 of the threat model
  to the new constants.

**Departures**

- A locked emailed code answers 422 `precondition_failed`, like an expired
  one, not 429: the console and the SDK already handle that code.
- The daily budget counts every challenge of the last 24 hours, texted or
  not; in prod every challenge is a text (test numbers are refused there).
- Per-address counting of a made-up bearer on routes that need a session is
  done where the bearer is resolved (a cache miss), not as a second bucket on
  every request: a bucket per address on every request would throttle an
  office or a mobile carrier behind one address.
- `capacitor://localhost` is new on the return-target list; before, the iOS
  app's origin was refused. Whether an OAuth round trip completes inside the
  iOS shell has not been tried on a device.
- Retrying a request to a credential route with the same Idempotency-Key now
  executes it again (a second API key, a second invitation), since its answer
  is never stored.

**Not yet verified**

- `orun validate` and `orun plan`: the CLI is not installed in the session
  that built this.
- The live limits on stage and prod (needs the merge), and the 340 migration
  applying to D1.
- Twilio is not configured in any environment, so the daily budget has only
  run against the fake provider.

## HD-6 — CI runs the unit tests

**What shipped**

- `.github/workflows/unit-tests.yml`: one job, **`Unit tests`**, on every
  pull request and every push to main, whatever files changed. It installs
  from the lockfile and runs `pnpm exec turbo run test --continue
  --concurrency=4` with the turbo cache forced off: every package's jest or
  vitest suite (35 tasks, about 3,900 tests), builds included, from a fresh
  checkout. Before this the Orun `<component>-tests · dev · Verify` lanes
  checked a test package's structure and never ran its tests, and
  `messenger.yml` ran only the Playwright suite.
- The cross-component guards (`tests/api-edge` fleet-exposure and the
  hardening suites, `tests/config-worker` deployment-config) therefore run
  on every change, not only when their own directory changes.
- What was failing on main, and what each needed:
  - **fleet-exposure**: `apps/bot-studio` is public by design (up-bots
    BT-5). It is now on the test's list of public Workers, as a *site*, with
    a new check that a public site holds no service binding, database, KV,
    bucket, Durable Object or queue: it can reach the fleet only through
    `api-edge`.
  - **messaging-facade-up5**: `DELETE` on an attachment has been allowed
    since UP-20. The test now states the real method table (POST on the
    collection; GET and DELETE on an item; everything else 405 and nothing
    forwarded).
  - **deployment-config**: `apps/bots-worker` binds `IDENTITY_WORKER`
    (BT-7); its `component.yaml` now declares `identity-worker` under
    `dependsOn` (advisory, like every peer edge).
  - **12 tests in `tests/api-edge` and the "wrangler config" block of
    `tests/membership-worker`** read a rendered `wrangler.jsonc`, which
    exists only at deploy time. They now read the committed
    `wrangler.template.jsonc`, which holds the same service bindings.
  - **`tests/integrations-worker` inbound-pipeline (5)**: the code is right
    and the test's fake was stale. `appendEventWithAudit` became two
    statements in one atomic batch when the database moved to D1; the fake
    still answered one statement with both rows, so the audit insert got no
    row, the emit threw, and the delivery was marked for retry. The fake now
    answers each statement with its own row.
- **bots-worker**: a long poll (`BotChat` `/list?wait=`, `BotInbox`
  `/updates?wait=`) left its timer pending after a message had answered it,
  for up to the full wait. The timer is now cleared on wake. This was the
  jest "worker process has failed to exit gracefully" warning in
  `tests/bots-worker`, and it held the Durable Object the same way.

**Verified**

- `pnpm exec turbo run test --continue --force` on a fresh worktree of main
  with these changes: 35 of 35 tasks pass, three runs in a row.
- `pnpm typecheck` and `pnpm lint` pass.

**Departures**

- A plain workflow, not the Orun lanes: the lanes' `quick-check` profile
  does not run a component's `preBuildCommand`, and the pinned composition
  is not this repository's to change. The lanes are left as they are.
- The exit warning in `tests/notifications-worker` (and, in other runs,
  billing and metering) is not a leak that could be found: with
  `--detectOpenHandles` each suite reports none, alone each exits cleanly,
  and under a full parallel run the warning moves from suite to suite. It is
  jest's 500 ms grace for a worker to exit, missed under CPU load. CI caps
  turbo at four tasks at once for that reason; the warning never fails a run.

**Not yet verified**

- The workflow on GitHub's runners: the pull request's own run is the first.
- Branch protection: main has none. The check to require is **`Unit
  tests`** (workflow "Unit tests"); with it, "First run, the shell and the
  chat in a headless browser" and `plan` are the other two that run on the
  changes they cover. Setting it is the owner's (or the orchestrator's).
- `orun validate` / `orun plan`: the CLI is not installed in the session
  that built this.

## HD-5 and HD-6, live

- **HD-5** (checked 2026-12-23 after the main run for `c55def1`, which
  applied migration 340 on stage and prod): on both
  `up-api-edge-stage` and `up-api-edge-prod`, `POST /v1/auth/login/complete`
  with a made-up challenge id and a different made-up bearer on every request
  answers 404 ten times and then 429 `rate_limited`; the Bot API path with a
  made-up token answers 401 through the new gate; `/health` is 200. No
  account was created and no code was requested. Not checked live: a real
  code expiring or locking (it needs a sign-in on a test account's mailbox),
  and the texts budget (no SMS provider is configured).
- **HD-6**: the `Unit tests` check ran green on GitHub's runners on the pull
  request (#79) before it merged, and again on main for the merge commit
  (`c333e5c`).

## HD-7 — patched web framework and dependencies

**What shipped**

| Package | Was | Is | Where |
|---|---|---|---|
| `next` (and `eslint-config-next`) | 15.0.3 | 15.5.31 | console |
| `react`, `react-dom` | 19.0.0-rc-66855b96-20241106 | 19.3.1 | console, Bot Studio, console tests |
| `@types/react`, `@types/react-dom` | `types-react` 19.0.0-rc.1 | 19.3.4, 19.3.0 | the same |
| `@opennextjs/cloudflare` | 1.0.4 | 1.21.2 | console |
| `@opennextjs/aws` | 3.6.2 | 4.3.1 (the one 1.21.2 pins) | console |
| `wrangler` (console) | ^4.14.0 | ^4.177.0 (OpenNext's peer) | console |
| `zod` | ^3.23.8 / ^3.25.76 | ^4.6.7 | console, bots-worker |
| `@hookform/resolvers` | ^3.9.1 | ^5.2.2 (the line that takes zod 4) | console |
| `@polar-sh/sdk` | ^0.48.1 | ^0.49.0 (accepts zod 4) | billing-worker |
| `vite` | 5.4.21 | 6.4.6 | Bot Studio, the mobile bundle |
| `vitest` | ^2.1.9 | ^3.2.7 | cli, mesh, sdk, webhook-verifier |

- `overrides` in `pnpm-workspace.yaml`, for packages that reach the tree only
  through a dependency that pins an older one: `postcss` inside `next`
  (^8.5.18), `body-parser` under OpenNext's `express` (^2.4.0), and, for
  tooling only, `cross-spawn`, `brace-expansion` and `js-yaml` under eslint.
- `.github/workflows/dependency-audit.yml`: the check **`Dependency audit`**
  runs `pnpm audit --prod --audit-level high` on every pull request, every
  push to main and once a day (an advisory is published against code that
  has not changed).
- One source change: `components/ui/zod-form.tsx` casts the resolver, whose
  types in zod 4 tell a schema's input and output apart.
- `next-env.d.ts` is as Next 15.5 writes it.

**Verified**

- `pnpm audit --prod`: 0 critical, 0 high (it was 7 critical and 35 high).
  Three moderate remain, all under OpenNext's build tooling (`qs`, `terser`,
  `semver`).
- `pnpm typecheck`, `pnpm lint`, and every unit suite (`turbo run test`,
  35 tasks) pass.
- The console builds as the deploy builds it (`node
  scripts/console-artifact.mjs build`: Next, then OpenNext) and writes
  `/up-build.json`; its sources no longer hash to the pinned prebuilt
  console, so the deploy builds from source. The mobile bundle
  (`build:mobile`) and Bot Studio build.
- The Playwright suite on chromium, with the strict CSP (every console error
  and CSP violation fails a test): 60 of 60 before main gained FL-2 and
  AC-2; on the tree merged with them, 62 of 63, the one failure being the
  flow lane's `chat-row-actions.spec.ts` "with a real finger", which then
  passed three runs of three alone (a timing failure in a long run on a
  loaded machine, not a difference in what the page does).

**Departures**

- `next` stays on 15.x (15.5.31, the newest): 16 is a major release and
  nothing here needs it.
- `@polar-sh/sdk` moved one minor (0.49.0), not to the `latest` tag's 1.x,
  which is a different API; 0.49.0 is the first that accepts zod 4.
- Development-only advisories that remain, none of them in anything
  deployed: `tinypool` under `vitest` (two critical; fixed only in vitest 4
  and later, a larger move for four small packages), `undici` and `ws` under
  `wrangler`'s `miniflare` (high; they go when every Worker's `wrangler`
  moves past 4.150, which is each lane's deploy tool and was left alone
  here), `plist` under `@capacitor/cli` (high).

**Not yet verified**

- Firefox, WebKit and the two phone engines: the messenger workflow runs
  them on the pull request.
- The native builds (the mobile workflow) and the deployed console on stage
  and prod: the pull request and the merge.

## HD-8 — removing someone from a workspace ends their messaging

**What shipped**

- `packages/db/src/messaging/removal.ts`: one atomic batch that ends a
  person's messaging in one workspace. Their active devices there are
  revoked (so every later offline pack leaves them out of its devices and
  names them in its signed revocation list); the devices' prekeys, web-push
  and native-push registrations and mesh credentials are deleted, with their
  pending device links and their Status; they are marked as having left
  every conversation of the workspace; and any group of the workspace left
  with members and no admin gets its longest-standing member as admin.
- `apps/messaging-worker`: `POST /v1/internal/organizations/{org}/members/
  {user}/removed` runs that batch and then revokes every one of the person's
  Mailboxes in the workspace (the socket closes, waiting envelopes are
  deleted, the Mailbox refuses anything further). Rows first, so no send can
  name a device whose Mailbox has been emptied. Idempotent; 503 when a
  Mailbox could not be reached, with the rows already done. It answers 404
  to anything but the fleet's own caller (`x-internal-caller:
  membership-worker`, no actor header); api-edge forwards no path under
  `/v1/internal/`.
- `apps/membership-worker`: after a removal (`DELETE …/members/{id}`) or a
  leave (`DELETE …/members/me`) has committed, it calls that route over a
  new `MESSAGING_WORKER` service binding (stage and prod). Two tries; a
  failure is logged without ids and never fails the removal.
- **The backstop**: messaging-worker's ten-minute Cron Trigger now also
  looks for people who still have an active device or a place in a
  conversation in a workspace where they hold no role any more, and ends
  their messaging there the same way (25 people a run).
- **The mesh bridge** checks that the device a packet's hint names belongs
  to an active member of the workspace before storing anything for it, as a
  send does; one membership call per person per request.
- **Account deletion** (`packages/db/src/messaging/account.ts`): before the
  account's conversation rows go, in every group where it is the only admin
  the longest-standing other member becomes admin. The response's `deleted`
  gains `promoted`.

**Verified**

- `tests/messaging-worker/src/member-removed.test.ts` (20 tests, SQLite with
  every migration, the real Mailbox): devices, keys, registrations, mailboxes
  and an open socket; the next offline pack's devices and revocation list;
  conversations left and the promotion (and that the new admin can manage
  the group); other workspaces untouched; idempotence; the 503 and its
  repeat; who may call the route; the sweep; account deletion's promotion.
- `tests/messaging-worker/src/mesh-bridge.test.ts`: two HD-8 cases (a
  recipient who is no longer a member; a removed sender).
- `tests/messaging-worker/src/route-authorization.test.ts`: the internal
  route has its own case, and the test still fails on an unlisted route.
- `tests/membership-worker`: the call's shape, its two tries, that an API
  key's removal calls nothing, that a refused removal calls nothing and a
  failed call does not fail the removal.
- The whole unit suite, `pnpm typecheck` and `pnpm lint` pass.

**Departures**

- "No longer a member" in the sweep is "holds no role assignment that has
  not been revoked in that workspace": the same record membership-worker
  answers messaging's gate from, read in the shared database. A removal and
  a leave both revoke every assignment. Anyone with any live assignment is
  left alone, so the sweep cannot end the messaging of someone the gate
  would still admit. It reads membership's table directly, as the retention
  sweep already reads every context's tables.
- membership-worker and messaging-worker now bind to each other. The edge
  from membership to messaging is acknowledged in
  `tests/config-worker/src/deployment-config.test.ts` beside the two
  existing cycles and is not a `dependsOn` (the graph must stay acyclic);
  on a fresh account `tooling/deploy/fleet-stubs.mjs` places the target
  first, and on stage and prod both Workers already exist.
- The person's Status in that workspace is deleted with the rest. Their
  attachments there are not: other members' messages may still point at
  them, and they go with the account.
- Other members' devices are not told by the server that someone left; the
  conversation's member list says so the next time they read it, and that is
  when a group's sender keys are rotated (unchanged from before).
- A person removed and later invited back registers a new device: the old
  ones stay revoked.

**Not yet verified**

- On stage and prod: it needs a member to be removed, and the two test
  accounts are the only members of the only test workspace.
- The first deploy of membership-worker with its new binding.
- `orun validate` / `orun plan`: the CLI is not installed in the session
  that built this.

## HD-9a — data retention that matches the published policy

HD-9 is two pull requests. This is the first: what is removed, and when
(items a, b, h and i of the task). The caps and delivery changes are HD-9b.

**What shipped**

- **Deleting a bot erases it** (`DELETE /v1/bots/{id}`). One atomic batch
  retires it: its commands, its AI persona, knowledge and wrapped key, its
  tool connections and their wrapped tokens, who may use it, its limits,
  blocks and reports are deleted, and its row is scrubbed to a number (the
  username becomes `deleted`, the token can never match). Then its update
  queue, webhook address and webhook secret are erased (a new `/erase` on
  the BotInbox object, which also cancels its alarm), and its chats are
  cleared: each chat's messages, then its `bots_chats` row. The response
  gains `pending`. Before this, deleting freed the name and left the rest.
- **Bounded and resumable.** A chat is a Durable Object, so clearing chats
  is one call each. A deletion clears up to 200 before it answers; account
  deletion makes at most 300 such calls a request and answers 503 ("try
  again") with what it did kept. A chat's row goes only once its messages
  have, so the rows left are exactly the work left, whoever does it next.
- **A Cron Trigger on bots-worker** (every ten minutes) finishes deleted bots
  that still have chats to clear, 400 calls a run. It also erases what a bot
  deleted *before* this change left behind: such a bot still has its
  username, which is how it is recognised.
- **Account deletion** (`DELETE /v1/me/bots-data`) now includes the bots the
  person had already deleted (the filter on `status <> 'deleted'` is gone;
  fully erased ones are skipped).
- **Texted sign-in codes** (`identity_phone_challenges`) have a retention
  rule (a day after they expire, as the retention page already said) and go
  with the account: the codes the account asked for and every code sent to a
  number on it.
- **An index of uploads** (migration `341_messaging_attachment_index`):
  `messaging_attachments` has one row per attachment (workspace, id,
  uploader, size), written before the object is stored and removed with it.
  Account deletion reads a person's uploads from it in pages of 500, ten
  pages a call, and answers 503 with more to do; it no longer lists every
  object of every workspace the person was in. Uploads made before the index
  are recorded by a one-time backfill on messaging-worker's Cron Trigger (a
  few pages of the bucket a run, its cursor in
  `messaging_attachment_backfill`); until it has finished, account deletion
  also looks the old way.
- **Indexes for the retention sweep** (migration `342_retention_indexes`):
  one on each column a rule filters on (ten tables), on
  `events_audit_entries.event_id` for "once no audit entry refers to it",
  and on texted codes' `expires_at` and `user_id`.

**Verified**

- `tests/bots-worker/src/erasure.test.ts` (7 tests, SQLite and the real
  objects): every table and the webhook after a deletion; no secret left in
  any column; nothing delivered to the webhook afterwards; 330 chats over a
  deletion and the sweep; a bot deleted the old way, by the sweep and by
  account deletion; account deletion over several requests.
- `tests/messaging-worker/src/attachment-index.test.ts` (12 tests): the row
  on upload and its removal; account deletion from the index with no
  workspace listed; more than a call's worth; the 503 and its repeat; the
  backfill with and without metadata in the listing, cut short and resumed.
- `tests/messaging-worker/src/account-deletion.test.ts` holds the retention
  page to the rules and to every table the migrations create;
  `no-plaintext.test.ts` knows what the two new tables may hold.
- The whole unit suite, `pnpm typecheck` and `pnpm lint` pass.

**Departures**

- The uploads index is two tables, not one: the second holds only the
  backfill's cursor. Both are on the retention page and in the policy.
- A request that still has uploads or chats to erase answers 503, which the
  edge's account deletion already treats as "try again"; nothing is lost
  between tries, but a person with thousands of uploads presses Delete more
  than once.
- The retention rule for texted codes shipped here although HD-5 added the
  index for the texts budget; this migration adds the one the sweep uses.

**Not yet verified**

- Migrations 341 and 342 on D1, the backfill against the real buckets, and
  bots-worker's first Cron Trigger: they need the merge.
- `orun validate` / `orun plan`: the CLI is not installed in the session
  that built this.

## HD-7 and HD-8, live

Checked on 23 December 2026, without signing in.

- **HD-7** (main `072a2a7`): the run on main was green for Unit tests,
  Dependency audit, the five browser engines, both native builds and the
  console's stage and prod lanes. On stage and on prod: `/login` answers
  200; the policy is the strict one (`script-src 'self' 'nonce-…'
  'strict-dynamic' 'wasm-unsafe-eval'`, no `unsafe-inline` for scripts or
  style elements) and the nonce differs between two requests;
  `/up-build.json` is served, names commit `072a2a7`, lists 129 files, and
  four sampled files (the build id, the two manifests, one chunk) hash to
  what it lists.
- **HD-8** (main `e643b37`): Unit tests and the dev lanes green;
  messaging-worker's stage check green; the membership-worker stage and
  prod checks and messaging-worker's prod check had not finished when this
  was written (the runner queue was over half an hour deep that day). On
  stage and prod the edge answers 404 to `POST /v1/internal/…/removed` and
  200 to `/health`. No member was removed from a workspace to try the
  change itself: the two stage test accounts have to stay.

## HD-9b — caps on stored keys, waiting mail and bot use

The second HD-9 pull request: items c, d, e, f, g and j of the task. No
migration; the Mailbox and bot objects add their own columns and tables the
first time they run.

**What shipped**

- **One-time keys are capped per device** (c). A device keeps at most 500
  unused one-time keys of each kind (`MESSAGING_LIMITS.maxStoredOneTimePreKeys`).
  The cap is inside the statement that inserts them, so parallel uploads
  cannot each count and then all insert; an upload past it stores keys up
  to the cap and answers as before. The app tops up to 100.
- **A mailbox has shares** (d). Each envelope's size is recorded. After a
  store, one sender's envelopes in a mailbox are held to 2 500 and 8 MiB
  (their own oldest go first), then the mailbox to 10 000 and 32 MiB (the
  oldest go first, whoever sent them).
- **A backlog is sent in pages** (d). A socket is sent at most 500 envelopes
  it has not acknowledged; the next go as it acknowledges. A live envelope
  is pushed only to a socket that has been sent everything before it, so
  order holds. `hello.pending` is still the whole count. The position is in
  the socket's attachment, so it survives the object being evicted; a new
  connection starts from the oldest unacknowledged envelope again.
- **Bridged envelopes count against their sender** (d). The mesh bridge
  takes one unit from the sending device's budget (600 a minute, a token
  bucket kept in that device's Mailbox object) for each packet, after the
  signature has shown the packet is that sender's and before it is stored;
  past it the answer for the packet is `retry`. Whoever carries the packets,
  and however many carriers, it is one budget.
- **The bridge dates a packet by its signed time** (j): its age, and the day
  its hint is checked against, come from the `sentAt` the sender signed, not
  the `created` field the carrier writes.
- **Bot limits outlast a cleared chat, and hold when they cannot be read**
  (e). A BotChat keeps the times a person wrote in their own table
  (`user_sends`, times only, 24 hours); the per-minute and per-day limits
  count from it. Clearing the chat leaves it; erasing (the account or the
  bot is gone) drops it. If `bots_limits` cannot be read, the default
  limits apply instead of none.
- **Webhook delivery runs from the alarm** (e). A new update, or a new
  webhook, sets the BotInbox alarm for now; only the alarm calls the owner's
  server: one update at a time, in order, each with a 10-second
  `AbortSignal.timeout`, at most 50 updates or 20 seconds a run, the rest on
  the next alarm. Backoff after a failure is unchanged.
- **Lists travel as one JSON parameter** (f): native-push token lookups and
  a bot's access list use `json_each`, so no statement depends on the list
  fitting D1's 100 bound parameters.
- **Web Push endpoints are limited to the push services** (g):
  `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`,
  `web.push.apple.com` and `*.push.apple.com`, HTTPS, default port, no
  credentials in the URL. Registration refuses anything else; a
  subscription stored earlier for another host is never called and is
  removed the first time a wake-up would have gone to it.

**Departures**

- The per-sender share is new behaviour for honest heavy use: a device that
  stays offline while ONE person sends it more than 2 500 messages (or
  8 MiB) loses the oldest of those, where before it lost nothing until
  10 000 in all. The mailbox was always a bounded queue; the bound per
  sender is now tighter than the bound overall.
- The bridge budget is per sending device and kept in that device's Mailbox
  object, not in the edge's rate limiter: the edge sees the carrier, and
  only the worker knows who signed a packet. It is the same number as the
  account's send cap (600/min) but a separate bucket, so a member's own
  sends and their bridged packets together can reach twice that.
- AI replies still run in the worker (after the response, via `waitUntil`),
  not inside the BotChat object. Moving them would put the provider call,
  the tool loop and the key unwrap inside the object; the limits that
  protect the owner's bill are now independent of where the reply runs, so
  this was left as it is.
- A page is 500 envelopes that the device has not acknowledged. The web
  client acknowledges each envelope once it is stored; an envelope it
  cannot store stays unacknowledged for that connection. If 500 such
  envelopes sat at the head of a mailbox the socket would be sent nothing
  more until they expire (30 days) or are acknowledged. Storing fails as a
  whole (the local database is unavailable) rather than per envelope, in
  which case nothing later could be stored either.

**Not verified**

- The Mailbox and bot objects are tested against SQLite and a fake socket
  and alarm runtime, not a deployed Durable Object: the `size` column added
  to existing mailboxes (`ALTER TABLE`, then each stored row's size set from
  its ciphertext, once), the alarm firing straight after a request sets it for
  now, and `AbortSignal.timeout` cutting off a webhook that does not answer.
- No live check creates the load these caps are for. After the merge the
  live check is limited to: sends, sockets and the bridge still answer for
  the stage test accounts' existing sessions, and unauthenticated probes
  still get what they got.


## HD-10 — the client keeps what it receives and sends only what was meant

**Scope.** The orchestrator narrowed the task while other lanes worked in
the same files: the outbox no longer re-writes an entry that was removed
(up-actions AC-2 did that); search and the lock-screen items went to other
lanes; the confirmations for removing a member and leaving a group went to
the groups lane (GR-1); of the attachment work, only the in-memory cache is here. What is
below is what this pull request changes.

**What shipped**

- **A received envelope is not lost to a local failure.** `Messenger.receive`
  treats four failures as the device's, not the message's (`store_closed`,
  `worker_failed`, `storage_unavailable`, `corrupt_state`, from the crypto
  worker): the envelope is not written as "could not be decrypted", the
  promise rejects, and the socket does not acknowledge it, so the server
  keeps it. The messenger reports the code through a new `onStorage`
  callback; the chat list shows "New messages can't be saved on this device
  right now. They are not lost: they arrive once it can." with a Reload
  button, and clears it when an envelope is stored again.
- **Deleted before it went means not sent.** `deleteForMe` removes the
  message's outbox entry in the same commit, and the ciphertext of an
  attachment that was still waiting to upload.
- **The outbox does not stall behind one entry.** A pass goes on to other
  conversations when an entry has to wait; entries behind it in the same
  conversation wait with it, so order holds; after three conversations in a
  row had to wait, the pass stops until the retry timer. An entry is given
  up (the message shows "failed", with try again) once it is 7 days old, or
  after 12 waits that were not the network or the server being down (a
  refusal with a reason from the server or the key store). Being offline
  does not count. Both numbers (`OUTBOX_DEADLINE_MS` and
  `OUTBOX_MAX_STALLS` in `lib/up/messenger.ts`) are this change's choice,
  not the owner's: either can be changed there without touching anything
  else.
- **The expiry sweep reads the store only when something is due.** The
  5-second timer stays; `pruneExpired` remembers when the soonest
  disappearing message is due (learned from the last look, and from every
  message that passes through the messenger) and returns at once before
  then. It still looks every 5 minutes, for what another window stored.
- **Opened attachments are bounded.** `AttachmentCache` holds at most 120
  entries and 192 MiB, least recently used first out, never one a view is
  showing. Object URLs are revoked on eviction, when the message leaves the
  thread (deleted, or its timer ran out) and when the provider unmounts.
- **A message sent again keeps its timer**: `retry` puts the disappearing
  time back in the payload.
- **The composer** refuses a message past 16,000 characters with the
  count, keeps the text, and shows a send that failed (the text goes back in
  the box). In a bot chat, Enter that confirms an input method's suggestion
  no longer sends.
- **The phone app and the camera.** Android declares `CAMERA` (not
  required to install); Capacitor's WebView client asks for it the first
  time the page does and grants or denies the page accordingly. iOS has
  `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription` and
  `NSPhotoLibraryAddUsageDescription`. The native microphone entries
  (`RECORD_AUDIO`, `NSMicrophoneUsageDescription`) are the calls lane's
  (CL-2), which needs them for calls as well as voice messages; until that
  merges a voice message cannot be recorded in the phone app, as before.
  The web page's `Permissions-Policy` is now `camera=(self)`, which the
  device-linking scanner needs. When the microphone or camera cannot be
  used, the message says which case it is and where to allow it on that
  platform (`lib/up/media/capture-errors.ts`).
- **Android backups.** `allowBackup` is false, with `fullBackupContent`
  (Android 11 and earlier) and `dataExtractionRules` (12 and later)
  excluding every domain from cloud backup and device-to-device transfer.

- **One WebKit-only test noise is named and ignored.** When a test
  navigates away while the crypto module's WebAssembly is still being
  fetched, WebKit logs the cancelled fetch as a console error; the other
  engines cancel silently. `e2e/engine-noise.ts` ignores that message for
  that one file's URL (`isCancelledModuleLoad`), in every spec's console
  check. It is not an ordering problem in the page: the fetch belongs to a
  page that is going away.

**Departures**

- The outbox's deadline and count are this change's choice (7 days, 12
  refusals); the task asked for "bounded tries or a deadline" and named no
  numbers. A message the mesh carried is not subject to them: it is not
  waiting, it is owed to the server.
- An envelope that met a store failure is retried on the next connection,
  as before, not on a timer of its own: while the socket stays open and the
  store stays broken, nothing changes except that the person is told.
- The attachment cache's bound means a long scroll through media downloads
  and decrypts again what it let go; the downloads are of ciphertext the
  browser's HTTP cache may still hold.
- `components/up/attachments.tsx` gains two small pieces (the hook retains
  what it shows; a hook that forgets the files of messages the messenger
  reports removed) and
  `conversation.tsx` one line to call it. Nothing else there was reshaped.

**Not verified**

- The native builds compile in CI ("Android debug APK", "iOS simulator
  app"); nobody has run them on a phone in this session. That the system
  prompt for the microphone and camera appears, that a voice message
  records in the Android WebView and in WKWebView, and that a restored
  Android phone comes up with no Up data are for the owner's devices.
- The storage notice was exercised by making the fake key store fail, not
  by a browser evicting or locking a real database.

## HD-9a, HD-9b and HD-10, live

Checked on 23 December 2026, without signing in.

- **Migrations 341 and 342** were applied on stage and on prod by main's
  run for HD-9a (`98e7d16`, 28 of 28 checks green). Both migrate logs list
  `341_messaging_attachment_index` and `342_retention_indexes` as applied
  and 340, 370 and 410 as already there: the runner applies an id that is
  lower than ones applied before it.
- **HD-9b** (`cda209f`): main's run 20 of 20 green.
- **HD-10** (`03340b1`): the stage and prod consoles serve builds that
  contain it; `/login` answers 200 and the `Permissions-Policy` header is
  `camera=(self), geolocation=(), microphone=(self), payment=(), usb=()` on
  both. On its main run the iOS simulator build was cancelled, not failed.
- **Not checked**: that bots-worker's scheduled sweep fires and that the
  attachment backfill runs without errors. CI's deploy checks for
  bots-worker and messaging-worker passed on stage and prod; the session
  that did this had no view of Worker logs or triggers. This is a check for
  the owner in the Cloudflare dashboard: bots-worker's cron trigger (every
  ten minutes) and its invocations, and messaging-worker's scheduled runs.
