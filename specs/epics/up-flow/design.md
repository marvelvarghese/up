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
`/up-build.json`. Opening offline keeps both true. As built:

**The service worker (`public/sw.js`)** keeps two things and nothing else.

- **The build's static files** (`/_next/static/**`, which includes the crypto
  worker and its `.wasm`; `/icons/**`; the manifest): cache-first, in a cache
  named after the build. On install the worker reads `/up-build.json`,
  checks the list against its own digest, fetches each static file and keeps
  it only if its SHA-256 is the one the list publishes. The cache therefore
  holds exactly the build CI hashed, and "Check this build" reads the same
  bytes offline as online. A static file the list did not name is kept the
  first time the page asks for it.
- **One copy of the app's page per workspace**: the page at
  `/w/{workspace}`, as the server sent it, headers included. Navigations are
  network-first, always, and a page from the network is never changed. Only
  when the network fails does the worker answer, with that copy, for any
  address under the workspace; the entry address `/` is redirected to the
  workspace last kept. The stored `Content-Security-Policy` header names the
  nonce the stored inline scripts carry, so the policy holds exactly as it
  was served: no `'unsafe-inline'`, no HTML written by the worker. A chat's
  address is never a cache key and never in a kept body, so no member id is
  written outside the sealed stores. An address with a query, a redirect's
  landing, an error and `/login` are never kept.
- **A new build is a new worker.** `scripts/build-hashes.mjs` stamps the
  worker's `BUILD` constant with a hash of every other served file's hash
  (and then publishes the stamped worker's own hash in the list). The browser
  sees a changed `sw.js` (served `no-cache`), installs it, it fills a new
  cache, and on `activate` deletes the caches of every other build.
- **Never touched:** anything from another origin (the API edge is another
  origin; the worker does not even look at those requests), anything that is
  not a GET, `/up-build.json` (always the network, so a stale list cannot
  vouch for a stale build), the pages' data requests (`?_rsc=`), `/sw.js`.
- **The native apps** carry the same file in their bundle. It does nothing
  there: at `capacitor://localhost` and `https://localhost` the worker
  installs no cache and answers no request. Their router, links and offline
  behaviour (up-mesh) are unchanged.
- **The panic wipe** (MS-11) empties Cache Storage, and must leave it empty:
  before it runs, the page tells the worker to drop its caches and keep
  nothing more (`up-forget`), and unregisters it. The sign-in page that
  follows loads with no worker.
- One hand-written file, no build step, no imports; the content-free push
  notification is as it was.

**The page**, so that the copy of one address can show any address.

- The shell takes its two panes from the address (`usePathname` →
  `pathSegments`) instead of the router's rendered tree.
- With no network (`navigator.onLine` false) a plain click on a link inside
  the workspace changes the address in place (`history.pushState`, which
  Next's router follows); the router would otherwise ask the server for the
  next page's data. Online, links are untouched.
- The visit that installs the worker loaded before the worker was in charge,
  so the page tells it where it is (`up-keep-page`: the worker reads only the
  workspace from it and fetches that page itself). In a build with no
  published list (a local one) it also names the static files it loaded.

**Starting with nothing but the device.**

- Three answers the app needs before anything is on screen are kept in the
  browser's local storage each time the server gives them, and used when the
  server cannot be reached: the member's profile, their workspaces, and each
  workspace's people (`lib/up/flow/remembered.ts`). They sit beside the
  session token, which can fetch all three; they are removed with it on
  sign-out, and the panic wipe clears local storage. A refusal from the
  server (signed out, no longer a member) is never overruled by them.
- A browser that already is a device opens as that device when the server
  cannot be reached (it has its record and keys), and asks the server whether
  it still is one when the network returns; if not, it says it was revoked,
  as it would have at start.
- Messages, drafts and keys were already on the device (the sealed stores);
  the outbox keeps what is written until the socket returns.

**Departure from the README's decision 3** ("caches only the app's own
static files; it never caches API answers"): the worker's caches hold only
the app's files and page, as decided. The three remembered answers above are
API answers kept on the device, outside the worker; without them the app
cannot show whose chats these are. They are limited to what the session
token beside them already gives.

**Tests.** `flow-offline.test.ts` runs the real `sw.js` against a made-up
browser (install, hash checks, cache-first, page copy and its headers, what
is never touched, the native origins, build replacement), the build stamp,
the address rules and the remembered answers; `device-session.test.ts` covers
opening as a device offline. `offline.spec.ts` loads the app, cuts the
network, reloads at a chat's address, reads the chat, goes to the entry
address, opens the chat from the list, writes a message and sees it sent when
the network returns (Chromium and Android Chrome). The WebKit projects run
with service workers blocked, for the reason in `playwright.config.ts`. On
Firefox the test is skipped: the harness can only take the network away
with Firefox's "Work Offline" switch, under which Firefox refuses a
navigation itself before any service worker is asked, and it cannot fail a
worker's own requests outside Chromium.

**Firefox: hands off, as a precaution.** In Firefox the worker registers no
fetch handler and keeps nothing; push and the badge are unchanged, and the
app opens from the network as it did before FL-6, so it does not open with
no network there. Why: on Firefox's test runs a page opened by a reload was
seen, now and then, to stop at "Opening your keys…" with the crypto worker's
script and module (both files the worker answers) never delivered. Nothing
shows the worker is the cause and nothing clears it; Firefox's offline
opening was never verified in a browser test either. The engine is told by
its name (`Gecko/` and a number in the user agent; the others say `like
Gecko`), since no capability separates them here. To lift: show the stall
with the worker hands-off (which clears it), or find and fix the cause.
`csp.spec.ts` and the build-check tests are unchanged.

## 7. Badges and sounds (FL-7)

As built.

- **The count** is the number of unread chats (as the Chats tab shows),
  muted chats left out unless a mention waits in them (`lib/up/flow/badge.ts`). A chat marked unread by
  hand counts. Nothing about a chat leaves the device for it: the system is
  given a number.
- **Installed web app:** `navigator.setAppBadge(count)` / `clearAppBadge()`
  from the page whenever the count changes. The service worker, on a push
  with the app not in front, calls `setAppBadge()` with no number (a push
  cannot say how many): a dot, which the page replaces with the count when
  it opens.
- **The tab's title** becomes "(3) Up", "(99+) Up" past 99, and the plain
  title at zero. Only what this wrote is ever removed from a title.
- **Native apps:** `@capacitor/push-notifications` has no call to set the
  badge, so `@capawesome/capacitor-badge` (9.0.0, for Capacitor 9) is added
  to the app and the bundle. It is used only where the member has already
  allowed badges (the app never asks for this by itself), and cleared at
  zero. On Android the number shows on the launchers that support one.
- **Sound and vibration** (`lib/up/flow/alerts.ts`) when a message arrives
  in a chat the member is not looking at, with the app in front. "Arrives"
  is a chat's unread count going up, which happens exactly then: the
  messenger does not count a message in the open chat, one's own message
  from a linked device, an edit, a reaction, a receipt or a deletion. Not
  for a muted chat, unless it mentions the member (below). Not for what was already unread when the app opened. At
  most one alert in three seconds, so a backlog is one sound.
- The sound is two short sine tones made in the page with Web Audio
  (under half a second): no file, nothing fetched, nothing for the policy to
  allow. A browser that will not play before the member has touched the page
  stays silent. Vibration is the phone's haptics in the native apps and
  `navigator.vibrate` where a browser has it.
- **Two switches** in Settings → Notifications, "Sound" and "Vibration",
  kept on the device per member, both on until turned off.
- Leaving the workspace (sign-out, another workspace) puts the plain title
  back and clears the icon.

**Mentions in a muted chat** (up-actions AC-6 marks a chat `mentioned`
when a message that mentions the member arrives and until the chat is read).
A muted chat with that mark counts on the icon and in the title. The sound
and vibration come once, with the message that puts the mark on; later
messages in the still-unread muted chat are quiet, the second mention among
them too (the record keeps one mark, not a count).

## 8. Keyboard shortcuts (FL-8)

One registry (`lib/up/flow/shortcuts.ts`): id, keys, label. The keys the app
listens for and the list a person reads are that one list.

| Keys | Does |
|---|---|
| `Ctrl/⌘ K` or `/` | search |
| `Ctrl/⌘ Shift F` | search in this chat |
| `Ctrl/⌘ Alt N` | new chat |
| `Alt ↓` / `Alt ↑` | next / previous chat |
| `Ctrl/⌘ Shift M` | mute or unmute this chat |
| `Ctrl/⌘ Shift E` | archive or unarchive this chat |
| `↑` in an empty message box | edit your last message |
| `?` | show the shortcuts |
| `Esc` | close what is open |

As built:

- A shortcut with no modifier (`/`, `?`) never fires while the focus is in a
  field, a text area or anything editable; there the key is a character.
  `↑` means "edit" only in the message box and only while it is empty.
- `Alt ↓` / `Alt ↑` are left to the text while the focus is in a field with
  text in it (some systems move the caret with them); from an empty field or
  anywhere else they change chat. They follow the chat list's own order, stop
  at either end, and are the only shortcuts that repeat while held.
- The modifier is ⌘ on an Apple keyboard and Ctrl elsewhere, and the list
  shows ⌘ ⌥ ⇧ or Ctrl Alt Shift to match. Letters are matched by the key's
  place (`event.code`), because Alt changes the character a letter types.
- Nothing fires while an input method is composing a character.
- Combinations a browser keeps for itself (`Ctrl N`, `Ctrl T`, `Ctrl W`) are
  not used.
- **Who answers:** one listener (`ShortcutsHost`, mounted by the shell) turns
  a key into a shortcut id; whatever is on screen answers it
  (`useShortcut`). The chat list answers search and new chat; the open chat
  answers search-in-chat; the host answers the rest. A key nobody answers is
  left to the browser (no chat open: mute and archive do nothing).
- Mute by key asks for how long, as everywhere (FL-2); unmute does not ask.
  Edit opens the actions lane's own edit dialog (AC-1) on the member's newest
  message, if it may still be edited.
- `Esc` is not intercepted: dialogs, menus and the two searches already
  close on it. It is in the list so that people know.
- The list is shown by `?` and under Settings → Keyboard shortcuts.

## What an older client does

| New thing | A client from before it |
|---|---|
| `chat-sync` (FL-1) | acks and ignores it; the chat keeps its state on that device |
| `ownDevicesOnly` on a send (FL-1) | never sends it; nothing changes for it |
| the mute route (FL-2) | keeps muting only on the device, as before |
| drafts, search, divider, shortcuts | on the device only: nothing to be compatible with |
| the offline shell (FL-6) | the new worker replaces the old on the next visit |
