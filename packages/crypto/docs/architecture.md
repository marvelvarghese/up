# crypto — architecture

A `turbo-package` component: TypeScript consumed from source by the web app,
around a WebAssembly module that is built from Rust and committed.

```
page (React)                     Web Worker                        WebAssembly
───────────────                  ─────────────────────────         ─────────────────────
openCryptoStore() ──open──────▶  takes the store's Web Lock
                                 fetches the .wasm with its
                                 integrity hash, instantiates ───▶ CryptoStore
                                 reads + decrypts the state  ───▶  importState(bytes)
store.encrypt()   ──call──────▶  runs it                     ───▶  libsignal-protocol
                                 exportState() → AES-GCM →
                                 IndexedDB (strict durability)
                  ◀──result───   answers only after the write
```

## The module (`rust/`)

- Depends on `libsignal-protocol` at one pinned tag and exposes one class,
  `CryptoStore`: one device's identity, prekeys, sessions and sender keys.
- libsignal's six store traits are implemented over plain `BTreeMap`s
  (`stores.rs`). Nothing in the module does I/O.
- `exportState()` returns every record as one protobuf message (`state.rs`;
  the records inside are libsignal's own serialisations) and
  `importState(bytes)` rebuilds the store from it.
- Three things make it run on `wasm32-unknown-unknown`:
  - **The clock is an argument.** `SystemTime::now()` panics there, so every
    call that needs the time takes `now_ms` from JavaScript, and Kyber prekey
    records are built by hand instead of with `KyberPreKeyRecord::generate`.
  - **Randomness is `crypto.getRandomValues`**, through getrandom's `wasm_js`
    backend (both getrandom 0.3 and 0.4 are in the tree; both are switched).
  - **libsignal's `async` functions are polled once.** The stores never wait,
    so every future is ready on its first poll; a pending one is a bug and
    panics.

## The wrapper (`src/`)

- `index.ts` — what the page imports. `openCryptoStore` starts a worker,
  asks the browser for persistent storage, and returns a client whose methods
  post a message and await the answer.
- `worker.ts` — one worker is one store. It handles calls one at a time, and
  after any call that changes the store it writes the new state before it
  answers: a ciphertext never leaves ahead of the ratchet state that produced
  it.
- `storage.ts` — the state at rest. AES-256-GCM under a key WebCrypto
  generated as **non-extractable**, kept in IndexedDB as a `CryptoKey`; the
  store name is authenticated with every record.
- **Held plaintexts.** `decrypt` and `groupDecrypt` take an optional
  `holdAs` (the envelope's id). The worker then seals the plaintext into the
  `held` object store in the same transaction as the ratchet it advanced, and
  a later `duplicate_message` for that id answers with it instead. A page
  that closed before storing a message gets it back when the server delivers
  it again. The page calls `release` once it has stored the message; what is
  never released is pruned on open after 30 days, the Mailbox's limit.
- **One holder per store.** Two tabs advancing the same ratchets would
  overwrite each other. The worker holds a Web Lock named for the store; a
  second opener waits (4 s by default) and then fails with `store_locked`.
- **Integrity.** The worker fetches the `.wasm` with the SHA-256 the build
  recorded in `pkg/integrity.json`, so a module that is not the one the
  JavaScript was built with does not load.

## Boundaries

- A library, not a runtime: it holds no credentials and makes no network
  call except fetching its own `.wasm` from the page's origin.
- Private keys exist in the worker's memory and, encrypted, in IndexedDB.
  They never reach the page: the API returns public halves only.
- Message plaintext rests in this database only while held: sealed under
  the same non-extractable key, until the page has stored it.
- It knows nothing of users, workspaces or the server API. An address is a
  name and a device id; the web app decides what they are.

## Known limits

- The whole state is rewritten on every change. With 100 one-time Kyber
  prekeys that is roughly half a megabyte per message; per-record writes are
  the fix when UP2 uploads real prekey batches.
- The base keys seen with a last-resort Kyber key are kept for ever.
- A browser that evicts IndexedDB destroys the device (design UP-E).

## The mesh link (up-mesh MS-5)

The same module carries what the offline mesh needs from Rust:

- `NoiseHandshake` / `NoiseTransport`: `Noise_XX_25519_ChaChaPoly_SHA256`
  through the `snow` crate (only its X25519, ChaCha20-Poly1305 and SHA-256
  primitives are compiled in), and `noiseGenerateKeyPair` for the link key.
- `ed25519Verify`: the check of the server-signed mesh credential and
  revocation list (`ed25519-dalek`, strict verification). In Rust rather than
  WebCrypto, because the iOS 16 WebView has no Ed25519 in WebCrypto.

The rules about who may link live in `packages/mesh`; this module only does
the cryptography. It added about 31 KB gzipped to the module.
