# Epic: up-safety (prefix SF): control over who reaches you and who can open Up

**Up protects messages in transit; this epic protects the person and the device. You can block someone, report a person or a message to the workspace's owners, lock the app behind your face, fingerprint or a passcode, keep chats out of screenshots and the app switcher, and you are told when one of your contacts starts using a new device.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **SF** (SF-1 to SF-5) |
| Mostly owns | `components/up/settings.tsx` (Privacy), `components/up/contact-info.tsx`, the native shells in `apps/mobile`, new files under `lib/up/safety/` |
| Migration numbers reserved | 390–399 |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| SF-1 | Block a person | A member can block another member: no messages, no Status, no calls from them. |
| SF-2 | Report a person, a message or a bot, and review reports | A member can report, and a workspace's owners can see and act on reports. |
| SF-3 | App lock | Up can ask for a face, a fingerprint or a passcode before it shows anything. |
| SF-4 | Screen security | Chats can be kept out of screenshots and the app switcher. |
| SF-5 | Know when a device changes | A chat tells you when the other person adds a device or their security code changes, in groups too. |

## Decisions taken (the owner can change any of them)

1. A block is enforced on the blocked person's sends by the server (it already knows who sends to whom) and on the blocker's device; the blocked person is not told.
2. A report goes to the workspace's owners. It contains what the reporter chooses to attach from their own device, since the server holds no message content. Reports of bots (already stored) appear in the same queue.
3. App lock protects the open app, not the stored data, which is already sealed; it uses the platform's biometric prompt in the native apps and a passcode on the web.

## Out of scope

Disappearing messages by default, hiding typing, IP-relay for calls.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
