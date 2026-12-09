# up-messenger (UP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| UP0 — the spec | | |
| UP1 — the crypto core | In review (UP-2). Built, tested in CI and in a browser; not yet on stage | #4 |
| UP2 — devices and keys | | |
| UP3 — one-to-one messages | | |
| UP4 — groups and a second device | | |
| UP5 — attachments and push | | |
| UP6 — the chat feels finished | | |

## UP1 — the crypto core (UP-2)

The spike succeeded: `libsignal-protocol` at tag `v0.109.2` compiles to
`wasm32-unknown-unknown` and runs a real session. The fallback in UP-A
(`vodozemac`) was not taken.

**What shipped**

- `packages/crypto` (`@saas/crypto`): a Rust crate (`rust/`) wrapping
  libsignal behind one `wasm-bindgen` class, `CryptoStore`; the built module,
  committed (`pkg/`); a TypeScript wrapper (`src/`) that runs it in a Web
  Worker and keeps its state encrypted in IndexedDB.
- `/lab/crypto` in `apps/web-console-next`: two identities in two workers,
  the handshake, messages both ways with their ciphertext sizes, the safety
  number, and the session continuing after a reload. Public: no sign-in.
- `.github/workflows/crypto.yml`: rebuilds the module on a clean runner in
  the pinned image, runs the tests against that build, compares it with the
  committed one, then drives the lab page in headless Chromium.
- `LICENSE` (AGPL-3.0), `NOTICE` (libsignal's credit, no affiliation with
  Signal), `packages/crypto/THIRD-PARTY-LICENSES.md`, a Source link on the
  lab page.

**Measured**

| What | Value |
|---|---|
| `up_crypto_bg.wasm`, raw | 656,533 bytes |
| `up_crypto_bg.wasm`, gzip -9 (as the runner measures it) | **263,855 bytes (0.26 MB)** — budget 1.5 MB |
| Build settings | `opt-level = "z"`, LTO, one codegen unit, `panic = "abort"`, then `wasm-opt -Oz` |
| Toolchain | Rust 1.98.1 (image pinned by digest), wasm-bindgen 0.2.130, binaryen version_134.a |
| First message of a session (prekey message, 9-byte plaintext) | 1767 bytes: it carries a Kyber-1024 ciphertext |
| Later messages (16-byte plaintext) | 72–121 bytes |
| A prekey bundle's public keys and signatures | 1796 bytes |
| Exported state with 100 EC and 100 Kyber one-time prekeys | 497 KB |

**Reproducibility**

The module is byte-reproducible when it is built as `linux/amd64`, and only
then: rustc's wasm32 output depends on the machine it runs on. A native arm64
build of the same source is 658,518 bytes; the x86_64 build is 656,533.

So the build script always runs the pinned image as `linux/amd64`. Three
builds of this source gave the same bytes (`up_crypto_bg.wasm` sha256
`9cdb74cb…dbdc5`): two GitHub runners from nothing, and an Apple-silicon Mac
under emulation. The committed `pkg/` is that build, taken from the pull
request's first Crypto core run, and `crypto.yml` fails if a fresh build ever
differs from it by a byte.

**The "done when" list**

| Line (implementation-plan.md) | State |
|---|---|
| CI builds the module from the pinned tag on a clean runner, with the Rust toolchain version pinned | True: `crypto.yml`, job "Build libsignal to WebAssembly and test it" |
| a headless-browser test runs X3DH with a Kyber prekey, then a 20-message double-ratchet exchange, both directions | True: `packages/crypto/test/browser/lab.spec.ts` (Playwright, Chromium), and the same exchange in Node (`test/roundtrip.test.mjs`) |
| `/lab/crypto` on stage shows the same exchange between two identities, with keys surviving a reload | True locally and in CI against a production build of the console. **Not yet on stage: a pull request deploys nothing.** Check after the merge |
| the gzipped module is under 1.5 MB, and the number is recorded in the status file | True: above |
| the repository carries libsignal's AGPL notice and the app has an About panel linking to the source | Notice: true. **About panel: not built.** The lab page carries a Source link and the licence line instead; the panel with the running commit belongs to the real client (UP3) |

UP1 is left unmarked in `implementation-plan.md` until the stage check is
done and the owner accepts the Source link in place of the About panel.

## Departures from the design

**UP1**

- **The stores are in memory, with the whole state snapshotted to
  IndexedDB.** Design §3 says the package "implements libsignal's store
  traits over IndexedDB". libsignal's store traits are synchronous in
  practice (its futures are polled once), and IndexedDB is not, so the traits
  sit over in-memory maps and the worker writes the exported state after
  every call that changes it, before it answers. Cost: every change rewrites
  the whole record, which is about half a megabyte once a device holds 100
  one-time Kyber prekeys. Per-record writes are the fix, due when UP2 uploads
  real prekey batches.
- **The whole state is encrypted, not only the private keys.** Design §3
  says private keys are wrapped before they are written. The record is one
  AES-256-GCM ciphertext under a non-extractable WebCrypto key held in
  IndexedDB as a `CryptoKey`, so session state and the peer list are
  unreadable at rest too.
- **One tab holds a store at a time.** Not in the design. Two tabs advancing
  the same ratchets would overwrite each other, so the worker holds a Web
  Lock named for the store and a second opener fails with `store_locked`.
  UP3's client has to decide what a second tab shows.
- **libsignal device ids are 1 to 127.** The design's `device.id` is a
  `dev_…` string. A protocol address needs a small integer beside it: UP2's
  `device` table needs a per-member device number in that range.
- **Integrity is checked by the worker's `fetch`, not by an HTML attribute.**
  The worker fetches the `.wasm` with the SHA-256 the build recorded; a
  module that does not match does not load (tested). The strict CSP and the
  build hash under About in the design's delivery rules are not part of UP1.
- **No About panel yet.** The lab page has a Source link to the repository
  and a licence line. It links to the repository, not to the exact running
  commit.
- **The package is `@saas/crypto`**, after the workspace's existing
  `@saas/*` packages, not `@up/crypto`.
- **The browser test drives `/lab/crypto`.** UP3 removes that page, so UP3
  must move the browser test to the real conversation view in the same
  change.

**Additions the design did not ask for**

- `trustIdentity` / `remoteIdentity` and the `untrusted_identity` error: the
  mechanics behind UP3's changed-identity banner (trust on first use; a
  changed key is refused until the application accepts it).
- Sender-key primitives (create and process a distribution message, group
  encrypt and decrypt), tested, for UP4.
- `packages/crypto/THIRD-PARTY-LICENSES.md`: the crates compiled into the
  module and their licences. It lists licences; it does not reproduce each
  licence's text.
