# mesh — architecture

```
 MeshNode ── one per workspace mesh on a phone
   ├─ MeshTrust     signing keys + revocation list (from the offline pack, gossip)
   ├─ Dedupe        exact recent ids + rotating Bloom filters
   ├─ hints         this device's recipient hints, yesterday/today/tomorrow
   └─ MeshLink ×N   one per neighbour
        ├─ Noise XX handshake → transport   (packages/crypto, WebAssembly)
        ├─ pad / encodePacket
        └─ Fragmenter / Reassembler
            ▲ chunks ▼
   MeshTransport.send(peer, chunk)   ← the native plugin (MS-6, MS-7)
   peerUp / peerDown / frame          → MeshNode
```

## The handshake

```
initiator (BLE central / TCP client)          responder
  → e
                                    ← e, ee, s, es   + responder's credential
  → s, se + initiator's credential
```

Each side checks the other's credential with `MeshTrust.verify`, passing the
static key Noise has just proven; the credential's `linkKey` must equal it. The
prologue is `up-mesh/1 ‖ 0 ‖ org`, so phones of two workspaces fail at the
second message before any credential is read.

XX reveals the responder's credential to an unauthenticated initiator (it is
encrypted, but to whoever started the handshake). A stranger nearby can
therefore learn "a member of workspace X, device Y" by connecting. Accepted:
the same is true of any discoverable radio, and the recipient hint keeps
traffic itself unlinkable. The initiator's credential is only ever sent to an
authenticated responder.

## Frames on a link

| Layer | Bytes |
|---|---|
| chunk (radio write) | `0x00 ‖ frame`, or `0x01 ‖ seq u16 ‖ index u8 ‖ count u8 ‖ piece` |
| frame | `0x01 ‖ handshake message` or `0x02 ‖ Noise ciphertext` |
| plaintext of a data frame | `len u16 ‖ packet ‖ zero padding` to a bucket |
| packet | `v ‖ kind ‖ id(16) ‖ ttl ‖ to(16) ‖ created u32 ‖ body` |

Transports deliver chunks reliably and in order. Anything that fails to
decrypt or parse closes the link; the phones link again.
