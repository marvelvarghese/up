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

Later milestones add native code here: the mesh transports (MS-6 LAN,
MS-7 Bluetooth) as Capacitor plugins, and push (MS-12).
