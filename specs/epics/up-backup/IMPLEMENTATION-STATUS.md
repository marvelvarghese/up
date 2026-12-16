# up-backup (BK): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| BK0: the spec | Merged | #48 |
| BK1: a backup file | Built: making one (BK-2, merged), restoring it (BK-3) | #60, #62 |
| BK2: phone to phone | Not started | |

## BK-2: the backup file, and making one

- `apps/web-console-next/src/lib/up/backup/format.ts`: the `.upbackup` format
  as designed (preamble, sealed header, ~1 MiB record units, the end unit;
  each unit's additional data binds its index), PBKDF2-SHA-256 at 600,000
  rounds, or a raw key (for BK-4's transfer), and the reader with distinct
  errors: not a backup, a newer version, a wrong passphrase (found at the
  header, before any record), cut off, damaged.
- `backup/history.ts`: every conversation, then its messages oldest first,
  without this device's sender key or device list.
- Settings → **Chat backup**: a passphrase twice (or a suggested five-word
  one), then the file goes to the share sheet where the device has one with
  files (phones: Drive, iCloud, Files…), otherwise it downloads.
- Tests: `tests/web-console-next/src/up/backup.test.ts` (8) and
  `e2e/backup.spec.ts` (a backup downloaded, starting `UPBK`).

### Departures from `design.md`

- **Photos and files are not copied into the backup** (design §3 had an
  "include photos and files" choice): a restored message keeps its link to
  Up's encrypted copy, which opens while the server still holds it. Copying
  the bytes in is a later task.
- **The Web Share API, not `@capacitor/share`**: the native app's web view
  offers `navigator.share` with files on iOS and Android, so no plugin was
  added; where it isn't offered, the file downloads.
- **The whole file is built in memory before it is handed over** (records are
  still read a page at a time): without attachments a history is small.

## BK-3: restore

- Settings → Chat backup → **Restore from a backup**: pick the file (on a
  phone the picker reaches Drive, iCloud and Files), type its passphrase.
  A wrong passphrase, a damaged or cut-off file, a transfer file, and another
  account's backup are each refused with their own message, before anything
  is written.
- `restoreHistory` adds conversations and messages that aren't here, in
  batches of 200; nothing here is replaced or deleted, messages of chats the
  backup doesn't hold are dropped, and a restored chat starts with no unread
  count and no devices (the next send asks the server who to encrypt to).
- An empty chat list offers "Have a backup? Restore your chats".
- Tests: two more in `backup.test.ts` (into a fresh store, a second restore
  adding nothing; never replacing) and an e2e (wrong passphrase refused, then
  restored).
