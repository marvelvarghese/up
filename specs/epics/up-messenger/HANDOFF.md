# Hand-off: how to continue building Up

Up is an end-to-end encrypted messenger for closed groups: libsignal compiled to WebAssembly runs in the browser; the Cloudflare Workers server is a key directory and a mailbox and never sees plaintext. The UI follows WhatsApp's layout, not its brand (indigo accent, own mark).

## Where things are

- **Repository:** `marvelvarghese/up` (public, AGPL-3.0). Read `AGENTS.md` first.
- **Orunbase workspace:** `up` (`ws_T1HM788Z`). Epics:
  - **EP-2 `up-messenger`** (prefix UP): UP0–UP3 shipped; UP7 in progress (UP-10 profile/Status UI, UP-11 delivery speed); UP4–UP6 to do.
  - **EP-3 `up-hardening`** (HD): to do.
  - **EP-4 `up-launch`** (LN): to do; most tasks need the owner first.
- **Design of record:** `specs/epics/up-messenger/` — `design.md` (what), `implementation-plan.md` (milestones and done-when), `IMPLEMENTATION-STATUS.md` (what actually shipped, every departure, every known gap — read it before touching anything), `risks-and-open-questions.md`.
- **Contracts:** `tasks/<KEY>.TaskContract.yaml`. `affects` is the ceiling on what a pull request may touch; `doneWhen` is what must be true.
- **Live:** app `https://up-web-console-next-{stage,prod}.cookpool.workers.dev`, API `https://up-api-edge-{stage,prod}.cookpool.workers.dev`. Stage shows sign-in codes on screen. Stage test accounts: `up-test-a@example.com` (owner of workspace `up-test-group`) and `up-test-b@example.com` (member). Do not create other accounts.

## Order of work

1. Finish UP7 if its pull requests are still open (UP-10, UP-11).
2. UP4: UP-13 groups, then UP-14 device linking (they touch the same send path; do not run them in parallel).
3. UP5: UP-16 push (no owner input needed for the code; the VAPID secret is the owner's), UP-15 attachments (needs an R2-scoped Cloudflare token from the owner, or the documented fallback).
4. UP6: UP-17, then UP-18.
5. HD-1 … HD-4, then LN-* as the owner provides what each needs.

## Landing a task (every rule is checked)

1. `task_get <KEY>` (Orunbase MCP) or `orun task show <KEY>`: read the contract and the rung.
2. Branch: `orun/<KEY>-<slug>` from `origin/main`.
3. Commit with the trailer: `git commit --trailer "Orun-Task: <KEY>" -m "<MILESTONE>: <one sentence>"`.
4. Before pushing: `pnpm install`, `pnpm typecheck`, `pnpm lint`, the tests for what changed (`tests/integrations-worker` has 5 failures on `main` that predate Up), `orun validate --intent intent.yaml`, `orun task check <KEY> --base origin/main`.
5. Pull request body: what changed, what was verified, then the manifest block:
   ```
   <!-- orun:manifest
   {"version":1,"task":"<KEY>","epic":"<epic slug>","skills":[{"name":"task-branch-pr","rev":"<orun-rev from the skill>"}]}
   -->
   ```
6. Wait for every check to pass. The merge to `main` deploys: stage first, then prod. After the deploy, probe the live URLs and record the result in `IMPLEMENTATION-STATUS.md` in the next landing.

## Rules that are not negotiable

- The server never sees plaintext, private keys or Status keys. The `no-plaintext` tests must keep passing.
- Only `api-edge` and `web-console-next` are public. `tests/api-edge/src/fleet-exposure.test.ts` must keep passing.
- Never edit an applied migration; add a new numbered one and register its checksum.
- Never print, commit or log a secret, a token, a sign-in code, plaintext or key material.
- No "last seen" or "online": the server must not hold presence.
- Pushing needs the `marvelvarghese` GitHub account. Orun commands need `ORUN_BACKEND_URL=https://api.orunbase.com`.

## Known gotchas

- No Rust on the owner's Mac: rebuild the crypto module only with `packages/crypto/scripts/build-in-docker.sh` (linux/amd64, byte-reproducible; CI compares hashes).
- The console's deploy smoke can run before the new version is served; re-run failed jobs once before investigating.
- Under full parallel `pnpm test`, some api-edge tests time out; run the suite alone before believing a failure.
- On phones Enter inserts a newline; tests must press the send button.
