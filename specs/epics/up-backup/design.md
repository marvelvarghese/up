# up-backup: design

## 1. What a backup holds

| Included | Not included |
|---|---|
| Conversations (direct and groups: names, photos, members' display names, mute, pins, disappearing timers) | Device identity keys, prekeys, libsignal sessions, sender keys |
| Every stored message: text, replies, reactions, notices, times, statuses | The outbox (unsent messages) |
| Contacts' names and photos as cached | Mesh credentials and the native relay's packets |
| Attachments: optionally, chosen at backup time (off by default; size shown) | Bot chats (they live on Up's server, up-bots) |
| Settings that are about chats (wallpaper, enter-to-send) | Sessions, tokens, push subscriptions |

Restored messages are history: they are shown and searchable, and new
messages from then on use the new device's own sessions.

## 2. The file: `.upbackup`

```
magic   "UPBK" | version u8 (1) | kdf u8 (1 = PBKDF2-SHA-256) | iterations u32 BE
salt    16 bytes
header  u32 BE length | AES-GCM(key, iv0, JSON header)   -- user id, created at,
                                                          counts, app version,
                                                          includes attachments
chunks  repeated: u32 BE length | 12-byte IV | AES-GCM ciphertext of ≤ 1 MiB
end     a final chunk whose plaintext is the 4 bytes "UPND" and the chunk count
```

- The key is PBKDF2-SHA-256 over the passphrase (at least 8 characters;
  the screen suggests a generated one), 600,000 iterations, the salt, 256
  bits; it is used only for this file.
- Each chunk's additional data is `"UPBK" ‖ version ‖ chunk index`, so
  chunks can't be reordered, dropped or spliced from another backup; the end
  chunk makes truncation detectable.
- The plaintext stream is newline-delimited JSON records
  (`{"t":"conversation",...}`, `{"t":"message",...}`, `{"t":"contact",...}`,
  `{"t":"attachment","v":{"id","part","of","bytes":<base64>}}`), so export and
  import stream and never hold the whole history in memory. An attachment
  line (up-media MD-7) carries a piece, at most 512 KiB, of the attachment's
  CIPHERTEXT as the server holds it; its key, type and name are in its
  message's line.
- The file name is `Up backup <date>.upbackup`.

## 3. Making a backup (BK-2)

Settings → Chats → Backup: "Include photos and files" (with the total size),
the passphrase twice (or "Suggest one": five random words from a 2,048-word
list), then "Back up". Progress shows; the result is:

- **Browser:** a download (a `Blob` from the streamed chunks).
- **Native app:** written to the app's cache with `@capacitor/filesystem`,
  then offered with `@capacitor/share`, so the person picks Google Drive,
  iCloud Drive, Files, Mail, or anything else installed.

Attachments (up-media MD-7) are written as the ciphertext they are stored as,
taken from this device when it has them and fetched from R2 when it does
not, each checked against the digest in its message. They are not decrypted
on the way: the key travels in the message's line, inside the same encrypted
backup. A backup with attachments works even if the originals later expire
from R2.

## 4. Restoring (BK-3)

Signed in on the new device, Settings → Chats → Restore (and an offer during
onboarding when the store is empty): pick the file (an `<input type=file>`,
which on phones opens the system picker, Drive and iCloud included), type
the passphrase. The importer checks the magic and header first (a wrong
passphrase fails at the header, before anything is written), then streams the
records into the message store: a conversation or message already present (by
id) is skipped, everything else is added. Attachments are re-encrypted into
the local attachment cache. A backup made by another user id is refused.

## 5. Phone to phone (BK-4)

1. The **new** device (signed in, as the same person) opens Restore → "From
   another device". It creates a transfer: `POST /v1/messaging/transfers`
   returns `{ transferId }`, and it generates a 32-byte key. It shows a QR of
   `up-transfer:<transferId>.<key base64url>`.
2. The **old** device opens Backup → "To another device" and scans the QR
   (camera, `BarcodeDetector` or the native scanner).
3. The old device streams the same chunk format, with the transfer key in
   place of the passphrase-derived key, to `PUT
   /v1/messaging/transfers/{id}/chunks/{n}`; the new device reads them from
   `GET .../chunks/{n}` (long-poll) and imports as they arrive.
4. The transfer is a Durable Object holding at most 8 chunks in flight
   (back-pressure), owned by the user who created it, open for 15 minutes,
   deleted when done. Both devices must be signed in as the same user.

The relay sees chunk sizes and timing, not content. The key never reaches the
server: it travels only in the QR, from screen to camera.

## 6. Alternatives considered and rejected

- **Automatic Google Drive / iCloud sync.** The owner chose the share sheet.
  Drive sync needs a Google OAuth app with Drive scope and Google's review,
  and iCloud needs CloudKit; the share sheet reaches both with no
  integration.
- **Backing up device keys too.** Would let a stolen backup impersonate the
  device; with libsignal's per-device model, a new device is safer and
  linking already exists.
- **Server-side backups.** Up would hold everyone's history under
  passphrases people forget; it breaks the promise that the server holds no
  plaintext-equivalent.
- **Argon2id instead of PBKDF2.** Stronger against GPUs, but needs a
  WebAssembly module in the bundle; PBKDF2 at 600,000 rounds (OWASP's 2023
  figure) is built into WebCrypto on every target. A later version byte can
  move to Argon2id.

## 7. Out of scope

Scheduled automatic backups, partial backups (one chat), exporting chats as
readable text, and restoring into a different account.
