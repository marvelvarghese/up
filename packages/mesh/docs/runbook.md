# mesh — runbook

## How it deploys

It does not deploy on its own: the messenger's mobile bundle includes it.

## Tests

```bash
pnpm --filter @saas/mesh test
```

The tests load `packages/crypto/pkg` (the committed WebAssembly module) and
run real handshakes in `SimNetwork`, a virtual-clock radio network with MTU,
latency and loss per link. A test that needs a topology builds it there.

## When a link will not open

`MeshNode`'s `onPeerClosed` reports why:

| Reason | Meaning |
|---|---|
| `handshake_failed` | different workspace (prologue), different protocol version, or a broken message |
| `other_workspace` | the credential names another workspace |
| `expired` / `not_yet_valid` | the credential's dates (or a phone's clock) |
| `revoked` | the device is on the latest revocation list |
| `unknown_key` / `bad_signature` | the phone's offline pack lacks the signing key, or the credential is forged |
| `link_key_mismatch` | the credential belongs to another device's link key |
| `handshake_timeout` | 15 s without finishing |
| `decrypt_failed` / `bad_frame` | a corrupt or lost chunk |

A phone that refuses everyone usually has a stale offline pack: bring it
online once.
