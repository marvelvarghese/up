# up-actions (AC): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| AC-1: Edit a sent message | Built; in review | this pull request |
| AC-2: Delete for everyone | Not started | |
| AC-3: Forward, and select several messages | Not started | |
| AC-4: Starred messages | Not started | |
| AC-5: Message info: who has it and who has read it | Not started | |
| AC-6: Mentions in groups | Not started | |
| AC-7: Polls | Not started | |
| AC-8: Share a location or a contact | Not started | |
| AC-9: Ask for a message again | Not started | |

## AC-1: edit a sent message

**What shipped.** A new encrypted wire kind, `edit` (`targetId`, `body`). The
sender's bubble menu has "Edit" on their own text messages for 24 hours; a
dialog takes the new text; every device that gets the edit replaces the text
and the bubble says "edited". The chat list's preview, search, and the quote
in replies to the message follow the edit. No server code, route, table or
migration changed: the server sees one more ordinary encrypted send.

**Where the code is.**

- `apps/web-console-next/src/lib/up/actions/`: `wire.ts` (the kind and its
  decoder), `edit.ts` (the rules: who, when, what follows), `host.ts` (the
  `ActionHost` the messenger hands to actions), `receive.ts` (dispatch).
- `apps/web-console-next/src/components/up/actions/`: `message-actions.tsx`
  (`useMessageActions`: the bubble's extra menu items, dialogs and marks),
  `edit-message.tsx` (the dialog).
- Shared files, touched only to call in: `wire.ts` (the union, and
  `decodeAction` before "unknown"), `messenger.ts` (`get actions()`, the
  receive branch, the text lane), `message-store.ts`
  (`StoredMessage.editedAt`), `conversation.tsx` (the bubble places the
  hook's three parts).
- `specs/epics/up-actions/design.md`: written here, for the whole epic.

**Departures from the README and the design.**

- "Within 24 hours" is measured by receiving devices between the two
  envelopes' server times, with five minutes of grace for an edit made at
  the last minute. A recipient who gets the edit later than that (the sender
  was offline, or the send was retried for a long time) keeps the original
  text while the sender's own bubble says "edited". The contract asks for
  exactly this ("an edit that arrives late … changes nothing"); it is written
  here because the two sides can then disagree.
- A caption on a photo or file cannot be edited (the README says "text
  only"; this reads it as "messages that are only text").
- A message that failed to send is corrected in place with no `edit` payload
  and no "edited" mark: "Try again" sends the corrected text.
- Repeats and ordering use the sender's own clock (`sentAt` of the edit
  against the stored `editedAt`), not an edit id: all edits of one message
  come from one member, and this also stops an older edit landing over a
  newer one.
- The edit screen is a dialog, not the composer, so the composer (which the
  media lane is changing) is untouched.

**Tests.** `tests/web-console-next/src/up/actions-edit.test.ts` (12 tests:
the wire kind; recipient and the sender's second device; reply quotes and
preview; a group; an edit from someone else; a late edit; a repeated and an
out-of-order edit; unchanged text; a failed message; a missing target).
`tests/web-console-next/e2e/actions-edit.spec.ts` (two browsers with the real
crypto module: edit, preview, reply quote, reload, no plaintext in anything
the server was sent). `tests/messaging-worker` (no-plaintext among them)
unchanged and passing.

**Not verified.**

- On a real phone (the long-press menu, the dialog above the keyboard).
- Against the deployed stage app with two signed-in accounts: this session
  does not sign in. The live check after the merge is limited to the app
  being served and the run on `main` being green; it is recorded with AC-2.
- An older client receiving an `edit`: covered by the unit test that an
  unknown kind decodes as `unknown` (which the messenger acks and ignores),
  not by running an old build.
- `orun validate` and `orun plan`: the CLI is not installed in these
  sessions.
