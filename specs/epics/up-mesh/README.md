# Epic: up-mesh (EP-5, prefix MS)

**Up keeps working when the network doesn't. A native Up app (Capacitor, iOS
and Android) carries the same end-to-end encrypted envelopes Up already sends
through its server, but carries them phone to phone too: over Bluetooth LE,
over a shared Wi-Fi or a phone's hotspot with no internet behind it, hop by
hop through other members' phones, and back to the server as soon as any
phone in the chain finds a signal. The design idea that keeps it small is
that nothing new is encrypted: a mesh packet wraps a libsignal envelope the
client already knows how to make, so offline is a second road for the same
message, not a second messenger.**

The inspiration is bitchat's Bluetooth mesh. The difference is Up's
promise: Up is for closed groups, so the mesh carries members of a workspace
talking to each other, not strangers talking to whoever is nearby. Who may
join the mesh is something the server certifies while you are online, and
nearby phones check it offline.

## Status

| Field | Value |
|-------|-------|
| Status | Proposed 2026-12-15. Awaiting the owner's review |
| Cluster | **MS** (MS0–MS5) |
| Owner(s) | `apps/mobile` (new: the Capacitor shell and its native mesh plugin) · `packages/mesh` (new: the mesh protocol, pure TypeScript) · `packages/crypto` (Noise link handshake) · `apps/messaging-worker` (mesh credentials, offline packs, the bridge route) · `apps/web-console-next` (the messenger, built static for the app) · `packages/contracts` + `packages/sdk` |
| Builds on | `up-messenger` (UP0–UP7): devices, libsignal sessions, sender keys, the sealed IndexedDB history, the outbox. `up-hardening`: the CSP, build hashes and threat model this epic extends |
| Changes | One new app (`apps/mobile`), one new package (`packages/mesh`), a static build of the messenger, four routes and one migration on `messaging-worker`, one new runtime secret per environment (`MESH_SIGNING_KEY`). Identity, membership and billing are untouched. The web app keeps working as it does today; it just can't use the mesh |
| Decisions locked (proposed) | (1) The mesh carries the existing libsignal envelopes; no new message cryptography. (2) Only members of the same workspace join a mesh, proven by a server-signed mesh credential checked offline. (3) Every hop is a Noise XX link, so a radio listener sees neither content nor routing headers. (4) Native code moves bytes; routing, dedupe and the link handshake live in shared TypeScript and Rust that the tests can run without a phone. (5) One outbox, two roads: the client sends by server when it can and by mesh when it can't, and dedupes what arrives by both |
| Gate | MS1 is the gate: if the messenger cannot run as a static bundle that opens with no network (cold start, airplane mode), stop and re-plan before any radio work. MS2 is the first milestone a person can use offline |
| Shipped as | |

## Read order

1. `design.md`: the pieces, the packet, the trust model, the decisions and the alternatives rejected
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong, and the default taken for each open question
4. `IMPLEMENTATION-STATUS.md`: what actually shipped (kept separate from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| MS0: the spec | this doc set and the task contracts | merged |
| MS1: Up in your pocket | `apps/mobile`: Capacitor iOS and Android shells bundling a static build of the messenger; CI builds both | the app installed on a phone in airplane mode cold-starts and shows its chats and history; back online it sends and receives exactly like the web |
| MS2: no internet, same room | mesh credentials and offline packs from the server; `packages/mesh` (packets, Noise links, dedupe, fragments); the local-network transport | two phones on a hotspot with no uplink find each other and chat one to one, encrypted, with ticks |
| MS3: Bluetooth and hops | the BLE transport on iOS and Android; multi-hop relay and store-and-forward | three phones in a line in airplane mode: A's message reaches C through B, and a message for a phone that walks in later is delivered when it does |
| MS4: offline and online are one app | one outbox for both roads, groups over the mesh, the bridge | a group chats over the mesh; when one phone gets signal, the messages queued in the mesh reach a member on the far side of the internet, and replies come back |
| MS5: ready for the stores | mesh threat model, metadata hardening, battery budget, panic wipe, native push, TestFlight and Play internal builds | the threat model's mesh section is merged with a test per limit; the app is on TestFlight and Play internal testing |

## Tasks

| Task | Milestone | What | Needs the owner |
|---|---|---|---|
| MS-1 | MS0 | this spec | review |
| MS-2 | MS1 | the messenger as a static, offline-first bundle | — |
| MS-3 | MS1 | `apps/mobile`: Capacitor shells and CI builds | an Apple developer team id for signing (debug builds work without) |
| MS-4 | MS2 | mesh credentials and offline packs (server) | — (`MESH_SIGNING_KEY` is generated at deploy) |
| MS-5 | MS2 | `packages/mesh`: packets, Noise links, dedupe, fragments | — |
| MS-6 | MS2 | local-network transport and the first mesh chat | two phones |
| MS-7 | MS3 | the Bluetooth LE transport | three phones, at least one iPhone and one Android |
| MS-8 | MS3 | multi-hop relay and store-and-forward | three phones |
| MS-9 | MS4 | one outbox, two roads; groups over the mesh | — |
| MS-10 | MS4 | the bridge | — |
| MS-11 | MS5 | mesh threat model, metadata hardening, panic wipe, battery | — |
| MS-12 | MS5 | native push and store builds | an Apple Developer account, a Google Play Console account, APNs key and FCM project |
| MS-13 | MS3 | the iPhone relays in the background (risk MS-A's fallback) | an iPhone and two other phones |
| MS-14 | — | the Mesh page in Settings: when it runs, the radios, relaying (open question MS-Q2) | an iPhone and an Android phone, to check the page on each |
