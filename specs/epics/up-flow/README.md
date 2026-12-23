# Epic: up-flow (prefix FL): finding your way around

**The chat list and the thread are where people spend their time, and a handful of missing conventions make Up feel unfinished there: pin, mute and archive hide behind a hover that phones do not have; a muted chat still buzzes; a half-typed message is lost when you switch chats; search finds a chat but not the message; nothing marks where the unread messages start; and the web app shows the browser's offline page with no network, although everything it needs is on the device.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **FL** (FL-1 to FL-8) |
| Mostly owns | `components/up/chat-list.tsx`, `public/sw.js`, `lib/up/push.ts`, search and scrolling in `components/up/conversation.tsx`, new files under `lib/up/flow/` |
| Migration numbers reserved | 370–379 |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| FL-1 | Chat actions by long-press and swipe | On a phone, a long-press or a swipe on a chat row offers pin, mute, archive, mark as unread and delete. |
| FL-2 | Mute that mutes | A muted chat does not notify, for 8 hours, a week or always, and each chat can choose its own notifications. |
| FL-3 | Drafts | A half-typed message waits in its chat. |
| FL-4 | Search that lands on the message | Search works inside a chat, and a result opens the chat at that message. |
| FL-5 | Where the new messages start | Opening a chat with unread messages shows a divider at the first of them, and a button returns to the latest. |
| FL-6 | The web app opens with no network | The installed web app and a browser tab open offline and show the chats that are on the device. |
| FL-7 | Badges and sounds | Unread counts show on the app icon and the tab, and a new message can make a sound. |
| FL-8 | Keyboard shortcuts | On a computer the common actions have keys. |

## Decisions taken (the owner can change any of them)

1. Mute must stop the notification, and the server sends pushes without knowing what is in a message. A device tells the server which conversation ids it has muted and until when (ids the server already has); the server then skips the push for an envelope of a muted conversation unless the sender marks it as a mention. Nothing else about the chat is revealed.
2. Drafts are kept in the sealed message store on the device and are not synced to linked devices.
3. The web app's offline shell caches only the app's own static files; it never caches API answers, and a new build replaces the cache (the build-hash check of HD-1 must still pass).

## Out of scope

Chat folders, scheduled do-not-disturb, custom notification sounds per chat.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
