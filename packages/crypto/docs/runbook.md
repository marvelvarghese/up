# crypto — runbook

## How it deploys

It does not deploy on its own. The web app (`web-console-next`) bundles the
wrapper and serves `pkg/up_crypto_bg.wasm` as a hashed static asset; a merge
that changes this package rebuilds and redeploys the console through the
usual convergence (`ai/context/operations.md`).

## Rebuilding the module

Needs Docker and nothing else.

```bash
pnpm --filter @saas/crypto build:wasm     # rewrites packages/crypto/pkg
pnpm --filter @saas/crypto test           # the round trip, against that build
git add packages/crypto/pkg
```

The build always runs the pinned image as `linux/amd64`, because the bytes
depend on the machine rustc runs on: a native arm64 build of the same source
is a different module. On an Apple-silicon Mac that means emulation, about
twelve minutes from cold and seconds after that. Do not build the image for
another platform and commit the result; CI will refuse it.

`pkg/` is committed on purpose. `.github/workflows/crypto.yml` rebuilds it on
a clean runner from the pinned toolchain and the pinned libsignal tag, runs
the tests against that fresh build, and fails if the committed files are not
byte-for-byte what it built. Without Docker, push the source change, let that
job fail, and commit its `up-crypto-pkg` artifact
(`gh run download <run> -n up-crypto-pkg -D packages/crypto/pkg`).

## Upgrading libsignal

One pull request, on purpose (risk UP-B: its API changes without notice):

1. Change the tag in `rust/Cargo.toml` and the string in
   `libsignal_version()` (`rust/src/lib.rs`).
2. Check its `rust-toolchain`/`rust-version`; raise the image tag and digest
   in `Dockerfile` if it needs a newer compiler. `wasm-bindgen`'s CLI version
   there must equal the crate version in `rust/Cargo.lock`.
3. Rebuild, run the tests, commit `pkg/` and `rust/Cargo.lock`.
4. Read libsignal's release notes for a change in a stored format. State
   written by the old module must still import: test with a real profile.

## Verify

- `pnpm --filter @saas/crypto test` — PQXDH, 20 messages each way, export →
  import, the safety number, last-resort keys, sender keys.
- In a browser, through the real messenger: `pnpm --filter @saas/web-console-next-tests test:e2e`
  (`e2e/chat.spec.ts`: two members, live and offline delivery, a reload, the
  vault's non-extractable key, a tampered module refused). The `/lab/crypto`
  page went with UP3.
- The gzipped module must stay under 1.5 MB; the workflow fails above it.

## Rollback

Revert the commit; `pkg/` goes back with it. State written by a newer module
is only a problem if the stored format changed (step 4 above).

## Common failures

- **`store_locked`** — the same store is open in another tab. Close it.
- **The module does not load, console shows an integrity error** — the
  `.wasm` being served is not the one the JavaScript was built with: a
  half-finished deploy or a stale cache. Redeploy the console.
- **`corrupt_state`** — the IndexedDB record did not decrypt or parse. The
  device is lost; the member registers again (and others see the
  changed-identity notice).
- **CI: "the committed pkg/ is not what the source builds"** — `pkg/` was
  built with something other than the pinned image, or the source changed
  without a rebuild.
