# Epic: up-actions (prefix AC): what you can do with a message

**A sent message is no longer final and no longer stuck where it was sent. You can fix a typo, take a message back from everyone, pass one on to another chat, keep the ones that matter, see who in a group has read it, call someone by name, ask a group a question with a poll, and share where you are. Every one of these travels as an end-to-end encrypted message of a new kind: the server learns nothing new.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **AC** (AC-1 to AC-9) |
| Mostly owns | `components/up/conversation.tsx` (the bubble and its menu), new files under `lib/up/actions/` and `components/up/actions/` |
| Migration numbers reserved | 350–359 (none expected) |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| AC-1 | Edit a sent message | A sender can correct the text of a message they sent in the last 24 hours, and everyone sees the corrected text marked edited. |
| AC-2 | Delete for everyone | A sender can take a message back from every device, and a group's admins can remove any message in their group. |
| AC-3 | Forward, and select several messages | Messages can be selected, one or many, and forwarded, copied or deleted together. |
| AC-4 | Starred messages | A person can star messages and find them again in one list. |
| AC-5 | Message info: who has it and who has read it | In a group, ticks mean everyone, and a message's info shows each member's delivered and read time. |
| AC-6 | Mentions in groups | Typing @ in a group offers its members, and a mentioned person is told. |
| AC-7 | Polls | A member can ask a chat a question with options, and everyone can vote and see the result. |
| AC-8 | Share a location or a contact | A person can send a place or another member's contact card. |
| AC-9 | Ask for a message again | A message that could not be decrypted can be asked for again instead of staying unreadable. |

## Decisions taken (the owner can change any of them)

1. Every action is a new encrypted wire kind (`lib/up/wire.ts`); a client that does not know a kind already acks and ignores it, so old clients are unharmed.
2. Edit: the sender, within 24 hours, text only; the bubble says "edited"; earlier versions are not kept.
3. Delete for everyone: the sender within 48 hours, and a group's admins for any message in their group, at any time. It leaves "This message was deleted". Its attachment is deleted from the server as an expired one is.
4. Forwarding re-encrypts for the new chat and marks the copy "Forwarded"; an attachment is forwarded by its existing encrypted copy and key, not uploaded again.
5. Group ticks mean everyone: two ticks when every member's device has it, coloured when every member with read receipts on has read it. Message info shows each person.
6. A mention notifies the person even in a muted chat (up-flow FL-2 owns mute).
7. Location is a point and an optional label sent once, opened in the device's own maps app; no live location and no map tiles from a third party.

## Out of scope

Message scheduling, reminders, pinned messages inside a chat, payments.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
