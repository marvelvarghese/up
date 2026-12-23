# Epic: up-groups (prefix GR): groups that run themselves, and Status that talks back

**A group today has a name, a photo and one kind of admin who cannot hand the job to anyone. This epic gives groups what a team or a family expects: a description, more than one admin, groups where only admins post, and a link or QR code to join. Status gets the two things people ask for first: answering one, and choosing who sees it.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **GR** (GR-1 to GR-6) |
| Mostly owns | `components/up/group-info.tsx`, `components/up/new-group-dialog.tsx`, `components/up/status-pane.tsx`, `components/up/status-provider.tsx`, `lib/up/status.ts`, the group-state payload |
| Migration numbers reserved | 380–389 |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| GR-1 | Group description and more than one admin | A group has a description, admins can make and unmake other admins, and removing or leaving asks first. |
| GR-2 | Groups where only admins post | Admins can limit who may send messages and who may change the group's details. |
| GR-3 | Join a group by link or QR code | An admin can share a link or QR code that lets a workspace member join the group. |
| GR-4 | Answer a Status | A viewer can reply to a Status or react to it. |
| GR-5 | Choose who sees your Status | A Status can go to everyone, everyone except some people, or only some people. |
| GR-6 | Broadcast lists | A person can send one message to many people as separate direct chats. |

## Decisions taken (the owner can change any of them)

1. Group name, photo, description and settings stay in the encrypted group state; the server keeps only who is a member and who is an admin, as today.
2. A group invite link works only for members of the same workspace (Up's groups are closed); it carries a random token, can be reset by an admin, and joining through it is recorded in the thread.
3. A reply to a Status is an ordinary encrypted direct message that quotes the Status.
4. Communities and public channels are a different product promise and are not in this epic.

## Out of scope

Communities, public channels, group calls (see up-calls), approval queues for joining.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
