# up-backup (BK): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| BK0: the spec | Merged | #48 |
| BK1: a backup file | Built: making one (BK-2, merged), restoring it (BK-3) | #60, #62 |
| BK2: phone to phone | Built: phone-to-phone by QR (BK-4) | #64 |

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

## BK-4: phone-to-phone transfer

- **New device**: Settings → Chat backup → *Receive chats on this device*
  opens a slot on the server and shows a QR code holding the slot's id and a
  fresh 256-bit key (and the same as text to copy). It waits, then opens what
  arrives with that key and restores it as BK-3 does.
- **Old device**: *Send to my new device* scans the code (where the browser
  has `BarcodeDetector`: Chrome on Android, recent Safari) or takes it pasted,
  seals its history as a `.upbackup` under that key (kdf `raw`) and sends it.
- **The relay** (`apps/messaging-worker/src/handlers/backup-transfers.ts`):
  `POST/PUT/GET/DELETE /v1/organizations/{org}/backup-transfers[/{id}]`, one
  person's slots only (anyone else: 404), ciphertext only, filled once, taken
  once, 15 minutes at most, at most 32 MB. A slot is deleted when taken,
  cancelled, found expired, when its owner opens another, and when the
  account is deleted.
- Retention page and privacy policy list it; they now also list the phone
  sign-in codes and the bots tables, which earlier PRs had left out.
- Tests: `tests/messaging-worker/src/backup-transfers.test.ts` (7), the routes
  in HD-3's authorization list, two unit tests for the code, and an e2e with
  two browsers: code shown, a bad code refused, history moved, and the relay
  holding a sealed `UPBK` file without the key.

### Departures from `design.md`

- **R2, not a Durable Object**: the relay keeps a slot as one object in the
  existing attachments bucket under `transfers/<user>/`, its expiry in the
  object's metadata. No new binding or class; expiry is enforced when a slot
  is touched, and an untouched expired slot stays until its owner opens
  another or deletes the account (it is ciphertext under a key the server
  never had).
- **The new device polls** every 2 seconds instead of holding a socket.
- **Scanning needs `BarcodeDetector`**; where the browser lacks it (iOS
  Safari before 17, Firefox), the code is copied and pasted.
- **The account-deletion gap for bots** this task's retention rows showed
  was closed by up-bots BT-8 (#63).
