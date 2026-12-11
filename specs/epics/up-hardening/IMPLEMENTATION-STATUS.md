# up-hardening (HD) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the epic's README.

| Task | State | PR |
|---|---|---|
| HD-1 — strict CSP, integrity, build provenance | Merged | #23 |
| HD-2 — Firefox, Safari, mobile browsers | | |
| HD-3 — threat model, review, abuse limits | Built; tests only, no runtime change | #25 |
| HD-4 — observability and runbooks | Built; live once merged and deployed | HD-4 |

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
  `Permissions-Policy` that allows only the microphone (voice notes), for
  this origin.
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

## HD-3 — threat model, route review and abuse limits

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
