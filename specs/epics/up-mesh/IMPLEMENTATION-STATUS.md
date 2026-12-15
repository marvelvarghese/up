# up-mesh (MS): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| MS0: the spec | Merged | #29 |
| MS1: Up in your pocket | In progress: the static bundle (MS-2) built; the native shells (MS-3) next | MS-2 |
| MS2: no internet, same room | Not started | |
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

## Departures from the design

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
