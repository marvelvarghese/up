# up-flow (FL): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| FL-1: Chat actions by long-press and swipe | Built; in review | (this pull request) |
| FL-2: Mute that mutes | Not started | |
| FL-3: Drafts | Not started | |
| FL-4: Search that lands on the message | Not started | |
| FL-5: Where the new messages start | Not started | |
| FL-6: The web app opens with no network | Not started | |
| FL-7: Badges and sounds | Not started | |
| FL-8: Keyboard shortcuts | Not started | |

## FL-1: chat actions by long-press and swipe

**What shipped**

- `specs/epics/up-flow/design.md`, for the whole epic.
- A chat's five actions (pin, mute, archive, mark as unread, delete chat)
  from one list (`lib/up/flow/chat-actions.ts`), offered four ways:
  - a **long-press** on a row (touch or pen, 500 ms) opens a bottom sheet
    with 48 px rows;
  - a **swipe** on a row, drawn per platform (`useNavStyle`): Apple's reveals
    buttons that stay (left: Archive; right: Pin, Mute); Material's acts when
    let go past 96 px or 35% of the row (left: archive; right: pin);
  - the **hover button** and **right-click**, for a mouse. The hover button
    is now `display: none` unless the device has a mouse and the window is
    641 px or wider, so on a phone it no longer sits over the unread pill
    taking taps;
  - a list of rows in **contact info** and **group info**.
- **Mark as unread**: `markedUnread` on the conversation record; the row
  shows the pill with no number; the Unread chip and the Chats tab's badge
  count it; opening the chat clears it.
- **Delete chat**, with a confirmation that says what happens: every message
  of the chat is deleted from this device and the member's linked devices;
  the conversation stays on the server and a group is not left; the chat
  returns to the list when something new arrives in it.
- **Linked devices.** A new wire kind `chat-sync` carries pin, archive, mark
  as unread and delete to the member's other devices only. The send is marked
  `ownDevicesOnly`, a new optional field of the send request: messaging-worker
  then requires the envelopes to name exactly the caller's other active
  devices, delivers to nobody else and sends no push. A device applies a
  `chat-sync` only from its own member. No new route, table or migration.
- The gestures' arithmetic is in `lib/up/flow/gestures.ts`, apart from the
  DOM; the strings are in `lib/up/flow/strings.ts`, each sentence whole.

**Also fixed, because the new tests met it**

- Archiving the only chat in the list hid the "Archived" entry (the empty
  list's note replaced the list), so the chat could not be reached again
  without a search. The entry now shows whenever there are archived chats.

- A note for own devices is not handed to the offline mesh (`mesh-api.ts`,
  one guard): the mesh checks a send against every device of the
  conversation, which such a note never names, so it waits for the server.

**Departures from the contract and the design**

- Mute is still "always" only: the three durations and the server's part are
  FL-2. The mute action is in every menu already, and `chatMuted` already
  treats a mute whose time has passed as over.
- Pin, archive and mark as unread also reach linked devices. The contract
  asks for that only of delete; the same note carries all four.
- The contract says "pin or mute" on the other side of a swipe: Apple's style
  shows both, Material's one (pin), because a Material swipe acts on release
  and can only mean one thing.
- Opening a chat on one device still does not clear its unread count on the
  member's other devices (it never did). Only a hand-set mark travels. A
  "read here, read everywhere" note would fit the same `chat-sync`; it is
  not in any FL contract.

**Verified**

- Unit, `tests/web-console-next/src/up/flow-chat-actions.test.ts` (23): the
  gesture arithmetic for both platforms; the actions and their wording; the
  record changes; the wire kind round-trips and an unknown change is
  ignored; and, over the real Messenger with the in-process server and three
  devices: delete empties the chat on the deleting device and the linked one
  while the other member keeps theirs and receives no envelope; pin, archive
  and unread reach the linked device; a member with one device sends
  nothing; a `chat-sync` forged by the other member changes nothing; a
  message that reached the linked device after the deletion survives it.
- Worker, `tests/messaging-worker/src/own-devices.test.ts` (7): the envelope
  list must be exactly the caller's other devices, in a direct chat and a
  group; anyone else's device is refused with 409 and nothing stored; no
  push; not combinable with `ephemeral`.
- Browser, `tests/web-console-next/e2e/chat-row-actions.spec.ts`, at 390 px
  with touch: the hover button is hidden and a tap at the row's right edge
  opens the chat; long-press opens the sheet (targets at least 44 px) and
  does not open the chat; both platforms' swipes; mark as unread and its
  badge; archive and back; contact info and group info; delete with its
  confirmation, across a reload, and the chat's return on a new message. A
  third test drives Chromium's real touch input (not synthetic pointer
  events) through a long-press and a swipe.
- The whole console suite on Chromium locally; the five engines in CI.

**Not verified**

- A real phone: the feel of the swipe, the haptic tap in the native apps,
  and that iOS Safari's own long-press preview stays away
  (`-webkit-touch-callout: none` is set; only a device shows it).
- Two real linked devices on stage: the stage test accounts have one browser
  each in these sessions.
- `orun validate` and `orun plan`: the orun CLI is not installed in these
  sessions.
