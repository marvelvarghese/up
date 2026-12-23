# up-flow (FL): design

How the eight tasks are built: the gestures on each platform, what travels
between devices, what the server learns, and where things are kept. Written
with FL-1; a later task that departs from it says so in
`IMPLEMENTATION-STATUS.md`. The decisions the README already took are not
argued again here.

Code lives in `apps/web-console-next/src/lib/up/flow/` (logic, no DOM) and
`src/components/up/flow/` (screens). The shared files (`messenger.ts`,
`wire.ts`, `message-store.ts`, `conversation.tsx`, `settings.tsx`) only call
into it. Every sentence a screen shows is in `lib/up/flow/strings.ts`, whole:
none is assembled from pieces, so the "reach" lane can translate each one.

## 1. A chat's actions (FL-1)

Five actions, always in this order: pin, mute, archive, mark as unread,
delete chat. Each is worded for the chat's state ("Unpin chat", "Mark as
read"). They are offered in four places, from one list
(`flow/chat-actions.ts`):

| Where | How it opens | Drawn as |
|---|---|---|
| A chat row, touch | long-press (500 ms, less than 10 px of movement) | a sheet from the bottom, rows of 48 px |
| A chat row, touch | swipe | per platform, below |
| A chat row, mouse | the hover button, or right-click | a dropdown menu |
| Contact info, group info | always there | a list of rows under the chat's settings |

**The hover button.** It is rendered only where there is a mouse and room for
two panes: `(hover: hover) and (pointer: fine)` and 641 px or wider. On a
phone it is `display: none`, so it cannot take a tap meant for the row.

**Swipes**, as each platform draws its own lists (`navStyle`, the same
switch the tab bar uses):

| | Swipe left | Swipe right | On release |
|---|---|---|---|
| Apple | Archive | Pin, Mute | past half the buttons' width they stay open as real buttons (76 px each); a tap on the row or a scroll closes them |
| Android (Material) | Archive | Pin | past 96 px or 35% of the row the action is taken and the row returns; short of that nothing happens. The action and its icon show behind the row while it is dragged |

A drag is a swipe only when it is clearly sideways (more than 1.5 times as
far across as down); otherwise the list scrolls (`touch-action: pan-y`). The
tap that would follow a long-press or a swipe does not open the chat. On the
row, the browser's own long-press menu for a link and iOS's link preview are
turned off. Native apps give a light haptic tap when the sheet opens and when
a swipe acts.

**Mark as unread** sets `markedUnread` on the conversation record. The row
shows the unread pill with no number, the Unread chip and the Chats badge
count it, and opening the chat clears it.

**Delete chat** asks first, then deletes every message of the chat on this
device, and on the member's linked devices. The conversation is not removed
from the server (the other people still have it) and, for a group, the member
stays in the group: the record is kept, empty, with `deletedAt`, and stays out
of the list until something new arrives. Messages not yet sent are dropped
with it. The other people's copies are untouched.

### Telling the member's other devices

A new wire kind, `chat-sync` (`flow/chat-sync.ts`), end-to-end encrypted like
a message:

```
{ v: 1, kind: "chat-sync", id, conversationId, sentAt, change }
change: { type: "pinned" | "archived" | "unread", value: boolean }
      | { type: "deleted", through: <ISO time> }
```

- It is encrypted for the member's own other devices and for nobody else.
  The send carries `ownDevicesOnly: true`, and the server holds it to that:
  the envelopes must name exactly the caller's other active devices
  (otherwise `409 device_list_mismatch`, answering that list), nothing is
  delivered to anyone else, and no push is sent for it.
- A device applies a `chat-sync` only when the envelope's sender is its own
  member. From anyone else it is acked and ignored, so nobody can delete, pin
  or archive another person's chat.
- `deleted.through` is the sort time of the newest message the deleting
  device held (or its clock, if later). A linked device deletes what sorts at
  or before it, so a message that reached it later survives, and the chat
  with it.
- A member with one device sends nothing.
- A client older than FL-1, or one that meets a `change.type` it does not
  know, decodes it as an unknown kind: acked, ignored, nothing shown.
- A note that the server keeps refusing is dropped after six tries: it is a
  convenience and must not hold receipts up behind it.

**What the server learns:** that one of a member's devices sent a note to the
member's other devices in a conversation, and when. Not which action, and not
the conversation's contents. It learns nothing when the member has one device.

Mute travels differently (§2), because the server has to act on it.

## 2. Mute that mutes (FL-2)

- The menu offers 8 hours, 1 week and Always. `mutedUntil` on the record is
  an ISO time or `"forever"`; a mute whose time has passed is not a mute
  (`chatMuted`), with no timer needed to end it.
- **The route.** `PUT /v1/organizations/{org}/conversations/{cnv}/mute` with
  `{ until: <ISO time> | "forever" | null }`, by a member of the conversation,
  for themselves. One row per (member, conversation) in a new table,
  `messaging_conversation_mutes` (migration 370): organization, conversation,
  user, `muted_until` (null for always), `updated_at`. `null` deletes the row.
  The retention sweep deletes rows whose time has passed, and account
  deletion deletes a member's rows. `GET
  /v1/organizations/{org}/conversation-mutes` returns the member's own mutes,
  which is how a linked device learns them.
- **The send path.** After storing envelopes, the server already knows which
  recipient devices have no open socket. Before pushing (Web Push, APNs, FCM)
  it drops the devices of members who have the conversation muted, unless
  that device's envelope is marked as a mention. The read happens after the
  answer (`waitUntil`), only when there is someone to push, and if it fails
  everyone is pushed: a buzz from a muted chat is a smaller fault than a
  message nobody hears of.
- **The mention mark** is per envelope, not per send:
  `envelopes[i].mention: true`, set by the sender's client on the envelopes
  of the mentioned members' devices (all of them for a mention of everyone).
  One flag for the whole send would wake every muted member of a group
  whenever anyone at all was mentioned. The "actions" lane (AC-6) sets it;
  until then no envelope carries it. The server cannot check it: a client
  that lies can buzz a muted member, and nothing more.
- **The member's other devices** learn of a mute two ways: at once, through
  a `chat-sync` change `{ type: "muted", until }` (§1), and, for a device
  that was linked or restored later, from the list route when it syncs its
  conversations. Whichever device learns of a mute first makes sure the
  server has it (`muteSynced: false` on the record until the server has
  confirmed), so a mute made offline is not lost, and the server's older
  list never undoes one that is still on its way.
- **On the device.** No in-app sound or vibration (FL-7) for a muted chat,
  except for a mention. The unread pill of a muted chat is grey, as now.
- **What the server learns:** which conversation ids a member has muted and
  until when; and, per send, which recipient devices the sender's client
  called mentioned (it already knows the recipients).
  Nothing about what is in the chat. The route is in the authorization table,
  the edge's route table, the retention page and the privacy policy's list.
- **What it does not do.** The push itself stays content-free, so a device
  that is woken cannot be told which chat woke it; that is why the skipping
  happens on the server.

## 3. Drafts (FL-3)

- A draft is `{ text, updatedAt }` on the chat's own conversation record
  (`draft`), sealed in the message store like everything else on the device.
  No new object store: the records are few, already in memory, and one small
  write keeps a draft; the store's shape does not change, so an older store
  opens as it is (a record without `draft` has none).
- The composer starts from the chat's draft. A change is written a moment
  after typing rests (300 ms), and at once when the text is emptied, when the
  chat is left, and when the page is hidden or closed. Empty or blank text is
  no draft. Sending empties the composer, which removes the draft. Delete
  chat removes it. The panic wipe deletes the message database, drafts with
  it; a draft is kept nowhere else.
- The chat row shows "Draft:" before the text in place of the last message's
  preview, except for the chat that is open. A chat with a draft is listed
  even while it is otherwise empty, and keeps its place: a draft does not
  move it up.
- Drafts are not sent anywhere: not to the server, not to linked devices
  (the README's decision 2), and a backup leaves them out.
- A draft is text only. A reply being composed (the quoted message) is not
  kept with it.

## 4. Search and getting to a message (FL-4)

- **Scan** (`flow/search.ts`). One scan over the message store for the
  list's search and for the search inside a chat: the same code, given every
  chat or one. It reads a page of each chat and always takes the newest
  message any of them still holds, so hits come newest first and the scan
  stops as soon as it has enough (thirty for the list). Every 200 messages it
  gives the page a turn, and it stops at once when it is aborted: a new
  keystroke drops the old scan. It answers a cursor to continue from. It makes
  no request. A test stores 20,000 messages and checks it finds, pauses,
  stops early and aborts. The security lane's HD-10 does not need to build
  the scan.
- **The window** (`flow/thread-window.ts`). What a chat shows is one unbroken
  run of its history: usually ending at the newest message ("live"), extended
  a page (60) at a time in either direction. A change to a message outside
  the window is ignored, so extending from its ends can never skip what lies
  between (the paging fault the audit found). The store gains `pageAfter`
  for reading forwards; its stored format does not change.
- **Going to a message** (a result from the list, a step of the search
  inside a chat, a tapped quote). If the message is in the window, the thread
  scrolls to it. If it is within 600 messages of the window, the window is
  extended until it is reached, so what lies between is loaded too. Further
  away, the window moves: a page around the message, read on in either
  direction as the member scrolls; a "Latest messages" button returns to the
  end. The message is brought to the middle of the thread and highlighted for
  two seconds. The thread scrolls itself only (`scrollIntoView` would also
  move clipped ancestors).
- **Asking** (`flow/jump.ts`). A result or a search step asks the chat's
  thread for a message through a small in-memory request, taken once by the
  thread when it is on screen. The message's id is never put in a URL.
- **In a chat.** A search button in the chat's header opens a bar: the
  field, "2 of 7", older, newer, close. It opens on the newest match. Enter
  steps to the older match, Shift+Enter back, Escape closes. At most 500
  matches are stepped through.
- A quote whose original is not on the device (deleted, expired, never
  received) says so in a toast instead of doing nothing.

## 5. Where the new messages start (FL-5)

- **The divider.** When a chat is opened, the thread notes how many messages
  the chat's record counted as unread, before opening marks it read. It finds
  the first of them by counting back from the newest (other people's
  messages, readable or not, are what the record counts), reading further
  back if it is not in the first page (up to 600 messages; beyond that the
  divider sits above the oldest one loaded). An "Unread messages" divider
  goes above it and the chat opens with the divider just under the top. The
  divider stays until the chat is left. Nothing unread: no divider, and the
  chat opens at the end as before.
- **The way back.** Whenever the thread is more than 320 px from its end (or
  its window was moved back, §4), a round button sits at the bottom right.
  It carries the number of unread messages below: other people's messages
  that have not been on screen yet, plus any that arrived past a window that
  was moved back. It goes straight to the end, without a smooth scroll: a
  smooth scroll would put everything in between on screen for a moment, and
  what is on screen is acknowledged as read. It replaces the "new messages"
  pill.
- **What has been seen.** An `IntersectionObserver` on the bubbles reports a
  message once at least half of it has been inside the thread while the page
  is visible. That moves "read up to here" forward (which is what the
  button's count is measured from) and asks for read receipts.
- **Read receipts.** `Messenger.markShown(conversationId, ids)` queues a read
  receipt for each shown message of someone else's that has none yet,
  however far back it is. Opening a chat still acknowledges its newest page
  at once, as it always has (`markRead`); `markShown` adds every other
  message that is actually shown. Receipts respect the member's setting, and
  nothing is sent for a group the member has left.
- Receipts that wait together (offline, a long scroll) used to be merged
  into one and cut off at the 500 ids one receipt may carry, the rest
  dropped. They are now merged only as far as one receipt holds, and the
  rest go in the next.

## 6. The web app with no network (FL-6)

The page's HTML is rendered per request with a CSP nonce and `no-store`
(HD-1), and "Check this build" hashes what the page loaded against
`/up-build.json`. The offline shell keeps both true:

- **Static files** (`/_next/static/**`, the icons, the manifest, the crypto
  module's `.wasm`): cache-first, from a cache named after the build's digest.
  The worker fills it from the list in `/up-build.json` and checks each file's
  SHA-256 against the list before keeping it, so the cache holds exactly the
  build CI hashed, and "Check this build" gives the same answer offline as
  online. A new build has a new digest: a new cache is filled and the old one
  deleted on `activate`.
- **Pages**: network-first, always. A page that came from the network is
  never changed by the worker. When the network fails, the worker answers a
  navigation with the copy it kept of the last successful response for the
  app shell, headers included: the stored CSP names the nonce the stored
  inline scripts carry, so the policy holds as it was served and nothing is
  loosened (no `'unsafe-inline'`, no worker-written HTML). Only the app's own
  shell routes are kept (`/`, `/w/**`), never `/login` with a code in it and
  never anything with a query string.
- **Never cached:** anything from the API edge (another origin; the worker
  ignores cross-origin requests entirely), `/up-build.json` itself (always
  fetched, so a stale list cannot vouch for a stale build), and any response
  that is not `200`.
- **The app, offline:** the device session, the message store and the crypto
  state are already on the device; the messenger starts with no socket, shows
  "Offline (messages wait)", and the outbox keeps what is typed until the
  socket returns.
- `sw.js` stays one hand-written file with no build step, served with
  `no-cache`, and still shows the content-free push notification.
- Tests: `csp.spec.ts` and the build-check tests unchanged and passing; a
  new e2e test loads the app, goes offline, reloads and reads a chat
  (Chromium and Firefox; the WebKit projects run with service workers
  blocked, for the reason in `playwright.config.ts`). The native apps do not
  register the worker for pages (their bundle is on the device) and are
  checked not to regress.

FL-6 reads how the mobile bundle is served before building, and records any
change to this section.

## 7. Badges and sounds (FL-7)

- **The count** is the number of unread chats (as the Chats tab shows),
  muted chats left out.
- Installed web app: `navigator.setAppBadge(count)` / `clearAppBadge()` from
  the page whenever the count changes, and from the service worker on a push
  (a push cannot say how many, so the worker sets a dot, and the page
  corrects it when it opens). The browser tab's title becomes "(3) Up".
- Native apps: the badge through `@capacitor/push-notifications`' local
  badge call where the plugin offers it, otherwise `@capawesome/capacitor-badge`
  (decided in FL-7 after checking what is installed); cleared when the count
  is zero.
- **Sound and vibration** for a message that arrives in a chat that is not
  the open one, while the app is in the foreground: one short sound from the
  app's own files (no network), and haptics on native. Not for muted chats
  (mentions excepted), not for one's own messages from a linked device. Two
  switches in Settings → Notifications, kept on the device, both on by
  default.

## 8. Keyboard shortcuts (FL-8)

One registry (`flow/shortcuts.ts`): id, keys, label, and what it does.

| Keys | Does |
|---|---|
| `Ctrl/⌘ K` or `/` | search |
| `Ctrl/⌘ Shift F` | search in this chat |
| `Ctrl/⌘ Alt N` | new chat |
| `Alt ↓` / `Alt ↑` | next / previous chat |
| `Ctrl/⌘ Shift M` | mute or unmute this chat |
| `Ctrl/⌘ Shift E` | archive this chat |
| `↑` in an empty composer | edit the last message (once AC-1 has edit; until then it is not registered) |
| `?` | show the shortcuts |
| `Esc` | close what is open |

A shortcut with no modifier (`/`, `?`) never fires while the focus is in a
field, a text area or anything editable. The list is shown by `?` and under
Settings → Keyboard shortcuts, from the same registry, with ⌘ on Apple
keyboards and Ctrl elsewhere. Combinations a browser keeps for itself
(`Ctrl N`, `Ctrl T`, `Ctrl W`) are not used.

## What an older client does

| New thing | A client from before it |
|---|---|
| `chat-sync` (FL-1) | acks and ignores it; the chat keeps its state on that device |
| `ownDevicesOnly` on a send (FL-1) | never sends it; nothing changes for it |
| the mute route (FL-2) | keeps muting only on the device, as before |
| drafts, search, divider, shortcuts | on the device only: nothing to be compatible with |
| the offline shell (FL-6) | the new worker replaces the old on the next visit |
