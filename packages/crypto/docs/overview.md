# crypto

The Up crypto core: Signal's `libsignal-protocol`, compiled to WebAssembly and
run in a Web Worker, with everything it holds encrypted in IndexedDB.

It is the only place in the product that touches libsignal. The web app
imports `@saas/crypto` and gets a promise-based API; the server never links
any of it (up-messenger design §3).

## What it gives the web app

```ts
import { openCryptoStore } from "@saas/crypto";

const store = await openCryptoStore({
  storeName: `${userId}.${deviceId}`,   // one per account and device
  address: { name: userId, deviceId },
});

// Publish: only public halves leave the worker.
const signedPreKey = await store.generateSignedPreKey();
const [lastResort] = await store.generateKyberPreKeys(1, { lastResort: true });
const kyberPreKeys = await store.generateKyberPreKeys(100);
const preKeys = await store.generatePreKeys(100);

// Start a session from someone's bundle (PQXDH), then talk.
await store.processPreKeyBundle(bundle);
const message = await store.encrypt(remote, plaintext);   // { messageType, body }
const text = await store.decrypt(remote, message);
```

Also: the safety number (`fingerprint`, `compareFingerprints`), identity
trust (`remoteIdentity`, `trustIdentity`), and sender keys for groups
(`createSenderKeyDistributionMessage`, `processSenderKeyDistributionMessage`,
`groupEncrypt`, `groupDecrypt`).

Errors are `CryptoError` with a stable `code`: `untrusted_identity`,
`session_not_found`, `duplicate_message`, `invalid_message`, `unknown_prekey`,
`no_sender_key`, `store_locked` and the rest in `src/types.ts`.

## What is in the directory

| Path | What |
|---|---|
| `rust/` | The crate: libsignal's store traits over in-memory maps, and the `wasm-bindgen` surface (`CryptoStore`) |
| `pkg/` | The BUILT module and its JS glue, committed, so no deploy lane needs Rust |
| `src/` | The TypeScript wrapper: the page-side client, the worker, the IndexedDB vault |
| `test/` | The round-trip tests (Node, against the real module) and the browser test of the lab page |
| `Dockerfile`, `scripts/` | The pinned build image and the build |

## Depends on

- libsignal `v0.109.2` (AGPL-3.0-only), pinned in `rust/Cargo.toml`

## Depended on by

- `web-console-next`: the device session (UP2) and messaging (UP3) drive it from the messenger

## Licence

AGPL-3.0-only, as libsignal is. Up is not affiliated with or endorsed by
Signal. See `LICENSE` and `NOTICE` at the repository root.
