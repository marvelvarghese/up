# mesh — overview

The Up mesh protocol (epic up-mesh, MS-5): how phones of one workspace talk to
each other with no internet, over whatever radio the native app gives them
(Bluetooth, a hotspot, a LAN). Shared TypeScript, so iOS and Android run the
same rules; the native plugin only moves bytes (design decision 1).

What it does today:

- **Links**: `Noise_XX_25519_ChaChaPoly_SHA256` between neighbours (from
  `packages/crypto`'s WebAssembly), with the workspace bound into the
  prologue. A link opens only if the peer's mesh credential is signed by a key
  in the offline pack, names this workspace, is in date, is not revoked, and
  names the Noise key the handshake proved.
- **Packets**: a 39-byte header and an opaque body (the libsignal envelope),
  padded to 256 / 512 / 1024 / 2048 / 4096 bytes, encrypted per link.
- **Fragments** for small radio MTUs (down to 20 bytes), **dedupe** so a
  packet is delivered once, and daily-rotating **recipient hints**.
- **Relay** (MS-8): a packet not for this phone is flooded on, `ttl − 1`, to
  every link but the one it came on, and **held** for up to 12 hours / 8 MB
  for phones not in range yet. A new link swaps id lists (`announce` /
  `want`) so only missing packets cross. A delivered envelope floods an
  `ack` back, and every phone holding a copy drops it.
- **A simulated radio network** (`@saas/mesh/testing`) for tests: a lost
  chunk drops the connection, which comes back, as the real transports do.

Pages: [architecture](architecture.md), [runbook](runbook.md).
