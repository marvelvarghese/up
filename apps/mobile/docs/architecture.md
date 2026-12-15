# mobile: architecture

```
apps/web-console-next ── build:mobile (Vite) ──► out-mobile/ ── cap sync ──► ios/, android/
                                                  index.html, assets/, sw.js, up-build.json
```

- **No server in the app.** `out-mobile/` is a single-page bundle with its own
  router (MS-2). Capacitor serves `index.html` for every path, so deep links
  resolve in the page.
- **CSP.** A meta-tag policy written at build time (`mobile/csp.ts`): scripts
  only from the bundle (plus `wasm-unsafe-eval` for the crypto module), styles
  by a build nonce, connections only to the API edge and its socket.
- **Build provenance.** The bundle's build writes `/up-build.json` (HD-1), so
  Settings → About on the phone checks the scripts it loaded against it and
  shows the digest, and names the platform (`src/lib/up/platform.ts`).
- **Icons and splash** are drawn from the mark's geometry by
  `scripts/icons.swift` (run it only when the mark changes; the PNGs are
  committed).
- **Generated, not committed:** `ios/App/App/public`, Android's
  `assets/public`, the Capacitor config copies, and the SPM symlinks; `cap
  sync` writes them.

## The mesh plugin (`UpMesh`, up-mesh MS-6)

App-local Capacitor plugin, registered by the app itself (iOS:
`UpBridgeViewController` in `UpMeshPlugin.swift`; Android: `MainActivity`
registers `mesh/UpMeshPlugin.java`). It moves bytes and reports peers; every
rule is in `packages/mesh`, in the page (design decision 1).

| JS | |
|---|---|
| `start()`, `stop()` | advertise and browse; drop every link |
| `send({ peer, data })` | one chunk (base64) to one peer, at most the peer's MTU |
| `peerUp { peer, initiator, mtu, transport }` | a connection is up; `initiator` starts the Noise handshake |
| `peerDown { peer }`, `frame { peer, data }` | |

**LAN transport.** Bonjour / NSD service `_up-mesh._tcp`, advertised under a
random `up-<16 hex>` instance name, new at every start (never a device or
user id). Of two phones that see each other, the one whose name sorts lower
dials; each chunk on the TCP stream is `length u16 | chunk`, MTU 8192.
iOS declares `NSLocalNetworkUsageDescription` and `NSBonjourServices`;
Android holds a Wi-Fi multicast lock while the mesh is on.

Bluetooth (MS-7) and push (MS-12) come next.
