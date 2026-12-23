# Epic: up-calls (prefix CL): voice and video calls

**Two members can call each other, with sound and with video, from the browser and from the phone apps. The call's media goes directly between the two devices where the network allows and through a relay that sees only ciphertext where it does not. The keys that protect the call are agreed inside the same end-to-end encrypted session the messages use, so the server that carries the ringing cannot listen.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **CL** (CL-1 to CL-4) |
| Mostly owns | new files under `lib/up/calls/` and `components/up/calls/`, the call button in the conversation header, the native shells' call integration |
| Migration numbers reserved | 400–409 |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| CL-1 | The calls spec and signalling | A design for calls, and the encrypted signalling that sets one up. |
| CL-2 | Voice calls | A member can call another member and talk. |
| CL-3 | Video calls | A call can carry video, with camera switch and picture-in-picture. |
| CL-4 | Calls that ring when Up is closed | The phone rings for a call when the app is not open. |

## Decisions taken (the owner can change any of them)

1. Signalling (offer, answer, candidates, hang-up) travels as encrypted messages of a new kind through the Mailbox; the server sees that a call is being set up between two devices, not its keys.
2. Media is WebRTC with DTLS-SRTP; each side checks the other's DTLS fingerprint against the one received inside the encrypted session, so a relay or the server cannot sit in the middle.
3. Relay: Cloudflare Realtime TURN, with short-lived credentials handed out by messaging-worker. It needs a TURN key from the owner; without it calls work only where a direct path exists, and the app says so.
4. One-to-one calls only. Group calls need a media server design of their own.

## Out of scope

Group calls, call recording, screen sharing, calling people outside the workspace.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
