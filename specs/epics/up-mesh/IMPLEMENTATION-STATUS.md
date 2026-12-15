# up-mesh (MS): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| MS0: the spec | Merged | #29 |
| MS1: Up in your pocket | Built: the static bundle (MS-2) and the native shells (MS-3); the airplane-mode check on a real phone is still to do | #30, MS-3 |
| MS2: no internet, same room | In progress: mesh credentials and offline packs (MS-4) merged; the mesh protocol (MS-5) built; the LAN transport (MS-6) next | #32, MS-5 |
| MS3: Bluetooth and hops | Not started | |
| MS4: offline and online are one app | Not started | |
| MS5: ready for the stores | Not started | |

## MS-2: the messenger as a static, offline-first bundle

`pnpm --filter @saas/web-console-next build:mobile` (with `UP_MOBILE_ENV=stage|prod`,
default `prod`) writes `apps/web-console-next/out-mobile/`: one `index.html`, one
script, one stylesheet, the crypto Worker and libsignal's WebAssembly, and the
icons. Nothing in it is fetched from a server, so it opens with no network.

- `apps/web-console-next/mobile/`: the Vite entry, the in-page router, stand-ins
  for `next/navigation` and `next/link`, and the meta-tag CSP.
- The app has the messenger's addresses (`/`, `/login`, `/onboarding`, `/join`,
  `/auth/callback`, `/w/{workspace}/…`); the console's admin pages are not in it.
- The web build is unchanged: `next build` passes, and the console's 505 unit
  tests pass with the new ones (`tests/web-console-next/src/up/mobile-bundle.test.ts`).
- Checked in a browser with every path served `index.html`, as Capacitor serves
  it: `/` goes to sign-in, and a deep link to a chat without a session goes to
  sign-in too. No console errors and no CSP violations. The signed-in flow on the
  bundle is checked on a phone in MS-3.

## MS-3: the native shells

- `apps/mobile`: Capacitor 9, app id `com.sourceplane.up`, iOS 16+ with Swift
  Package Manager, Android API 26+. `webDir` is the MS-2 bundle.
- The bundle now writes its own `/up-build.json` (HD-1), and Settings → About
  names the platform ("Up for iOS", "Up for Android", "Up for the web").
- The API edge allows `capacitor://localhost` (iOS); Android's
  `https://localhost` was already allowed.
- Icons and splash screens are drawn from the mark's geometry
  (`apps/mobile/scripts/icons.swift`).
- CI: `.github/workflows/mobile.yml` builds an Android debug APK and an iOS
  simulator app on every PR that touches the app or its bundle, and keeps
  both as run artifacts for 14 days.
- **Not verified here:** the airplane-mode cold start and an online
  send/receive on a physical phone. Both builds were made and the bundle was
  exercised in a browser; nobody has yet held the app on a phone.

## MS-4: mesh credentials and offline packs

- Migration `260_messaging_mesh_credentials`: one row per device, the
  credential last issued (link key, signing key id, times). The signed bytes
  are rebuilt, never stored. Swept 1 day after expiry; deleted with the account.
- `POST /v1/organizations/{org}/devices/{dev}/mesh-credential` `{ linkKey }`:
  the owner of an active device gets `{ payload, signature, claims }`, signed
  with Ed25519 over the ASCII of the base64url payload. 14 days.
- `GET /v1/organizations/{org}/mesh/offline-pack`: the signing keys, every
  active device's identity, signed and Kyber last-resort prekeys (no one-time
  key read or spent), and a signed list of devices revoked in the last 15 days.
- `MESH_SIGNING_KEY` is generated at deploy by
  `tooling/deploy/mesh-signing-key.mjs` when absent; without it both routes
  answer 503 `mesh_unavailable`.
- Audit: `mesh.credential_issued` (device), `mesh.pack_fetched` (workspace, counts only).
- Tests: `tests/messaging-worker/src/mesh.test.ts`, a row per route in the
  HD-3 authorization table and the edge's route table, the no-plaintext and
  retention tests taught the new table.

## MS-5: the mesh protocol

- `packages/crypto` gains Noise XX (`snow`, X25519 + ChaCha20-Poly1305 +
  SHA-256 only) and Ed25519 verification (`ed25519-dalek`). The module is
  rebuilt reproducibly (same sha256 twice) and grew 264 → 295 KB gzipped.
- `packages/mesh`: the packet codec and padding buckets, fragments (MTU down
  to 20), dedupe (exact set + rotating Bloom filters), daily recipient hints,
  `MeshTrust` (credential and revocation-list checks), `MeshLink` (the
  handshake and encrypted frames), `MeshNode` (links, dedupe, delivery) and
  `SimNetwork`, a virtual-clock radio network for tests.
- Tests (31, against the real WebAssembly): a 2 KB packet over a 185-byte MTU;
  a packet arriving twice delivered once; packets on the wire only in padding
  buckets; links refused for another workspace (by credential and by
  prologue), an expired, revoked, forged or stolen credential; a lost chunk
  closes the link; a stalled handshake times out.

## Departures from the design

- **MS-3: `apps/mobile` has no `component.yaml`.** It deploys nothing, and an
  Orun component without a deploy target would only add an empty lane; its
  builds run as plain Actions (`mobile.yml`), like the messenger's e2e suite.
- **MS-3: Swift Package Manager, not CocoaPods**, for the iOS shell
  (Capacitor 9's default; no Ruby toolchain on CI or laptops).

- **MS-5: Ed25519 verification is in the WebAssembly module**, not WebCrypto
  (the design left it unsaid): the iOS 16 WebView has no Ed25519.
- **MS-5: a link that drops a chunk closes** instead of retrying: Noise
  transport nonces must arrive in order, and the radios' own links are
  reliable, so a gap means a fault; the phones relink.

- **design §3: no separate signing-keys route.** The signing keys travel in
  the offline pack (and every credential names its key id), so
  `GET /v1/mesh/signing-keys` was not built. The pack is the one thing a phone
  fetches to go offline.
- **design §5: no names or avatars in the offline pack.** The app already
  keeps the workspace's people directory; the pack carries keys only.

None yet.

- **design §2: Vite, not Next's static export.** Capacitor serves the same
  `index.html` for every extension-less path, and Next's export is one HTML
  file per route whose client router fetches a per-route payload. So the app
  bundle is a true single-page build: Vite bundles the same components, and
  `mobile/next-navigation.ts` and `mobile/next-link.tsx` stand in for Next's
  router (aliased at build time). This is the fallback risk MS-B named.
- **design §2: no script hashes needed.** The bundle has no inline script, so
  its policy is `script-src 'self' 'wasm-unsafe-eval'`. Run-time `<style>`
  elements (the dialogs' scroll lock) carry a per-build style nonce; it unlocks
  styles only, never scripts.
