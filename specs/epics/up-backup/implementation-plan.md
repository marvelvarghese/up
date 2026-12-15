# up-backup: implementation plan

## BK0: the spec (BK-1)

**Done when** this doc set and the task contracts are on `main`.

## BK1: a backup file (BK-2, BK-3)

BK-2: the format (`lib/up/backup/`), the writer (streamed, chunked, with or
without attachments), Settings → Chats → Backup, download in the browser,
filesystem and share sheet in the native app.

BK-3: the reader, the merge into the message store, Settings → Chats →
Restore and the onboarding offer.

**Done when** a backup made in one browser profile restores in another for
the same user (e2e on stage); a wrong passphrase, a truncated file and a
file from another user each fail with a clear message and write nothing.

## BK2: phone to phone (BK-4)

The transfer Durable Object and routes on messaging, the QR on the new
device, the scanner on the old device, streamed import.

**Done when** two browser profiles of the same user move the history by
QR (e2e with the QR text passed between pages), and the relay's stored
chunks are ciphertext.
