# up-media: design

Written by MD-1 for the whole epic. Where a later task builds something
differently, `IMPLEMENTATION-STATUS.md` says so; this page is the intent.

## 1. What does not change

- A file is sealed on the device under a fresh AES-256-GCM key
  (`lib/up/attachments.ts`, format `up-attachment:v1`, padded to 4 KiB) and
  only the ciphertext is uploaded. The key, the digest and everything that
  describes the file ride inside the Signal-encrypted message.
- An attachment message is a `text` payload with an `attachment`. Its `body`
  is the caption, or a label such as "📷 Photo", so a client that knows
  nothing of attachments still shows a line.
- The server learns what it learned before: that a member uploaded some
  bytes of a padded size, and that a member fetched them. No name, type,
  dimension, duration, caption, album, thumbnail, waveform or link reaches it.
- No new table, no migration. One new route in the whole epic (§6).
- The page's Content-Security-Policy keeps `connect-src` as it is: the
  browser talks to the edge and nothing else.

## 2. The wire: new fields, all optional, all inside the encrypted payload

Every addition is a field an older client's validator does not copy, so an
older client drops it and keeps the message. A malformed new field is
dropped by a new client too; it never costs the message.

| Field | On | Task | Shape | An older client shows |
|---|---|---|---|---|
| `attachment.thumbnail` | photos (video from MD-3) | UP-20, MD-3 | base64 JPEG or WebP, at most 16 KiB | photos: the same; video: nothing (it drops a thumbnail on a file) |
| `attachment.width`, `height` | photos, video | UP5, MD-3 | integers 1–16384 | the same |
| `attachment.album` | photos | MD-1 | `{ id: 16 hex, index: 0…count-1, count: 2…30 }` | each photo as its own message, in order |
| `attachment.video` | a `file` whose type is `video/*` | MD-3 | `{ durationMs: integer ≥ 0 }` | a file row with a download link |
| `attachment.waveform` | voice notes | MD-4 | base64 of at most 64 bytes, one loudness (0–255) per bar | the plain audio player |
| `preview` (on the `text` payload, not the attachment) | a message with a link and no attachment | MD-5 | `{ url, title, description?, site?, image? }`; `image` as a thumbnail above | the text, with the address in it |

Why video is `kind: "file"` plus a marker and not a new `kind: "video"`: an
older client REFUSES a payload whose attachment kind it does not know (the
whole message becomes "Couldn't decrypt"). A file it can at least download.
The phone apps bundle the web build and update on the stores' schedule, so
"older client" is a real case, not a deploy race. For the same reason a
video's length is in `video.durationMs`, not in `durationMs`, which older
clients cap at fifteen minutes and reject above.

Albums are separate messages on purpose: each photo keeps its own receipts,
reactions, expiry and deletion, retry works per photo, and the sender-key and
device-list rules are untouched. The receiving thread folds NEIGHBOURING
photos of one album from one sender into one bubble (`lib/up/media/albums.ts`);
anything that lands between two of them splits the album, which is what
happened in time.

## 3. Sending: the preview, sizes, and the outbox (MD-1, MD-2)

**The preview** (`components/up/media/send-preview.tsx`). Picking (several
files at once), pasting and dropping (MD-2) all open it; nothing is sealed or
sent before "Send". One item at a time on a dark stage, a strip of
thumbnails to move between them and "add more", and under it:

- a caption for each item (what was typed in the composer becomes the first);
- remove;
- for photos: rotate (quarter turns), crop (a frame with four corners; drag,
  or the arrow keys on a focused corner), and "Send as a file".

At most 20 items a send. A file over 25 MB is left out with a line saying so.

**Sizes** (`lib/up/media/photo.ts`, `prepare.ts`). A photo is drawn on a
canvas with its rotation and crop, at most **2048 px** on its longer side,
and encoded as JPEG at quality 0.85. That re-encoding is what removes the
location, the camera and the time a file carries: they are not in the pixels.
Transparent areas become white. Never scaled up. "Send as a file" sends the
picked bytes untouched (kind `file`), and the switch says what that means.
A GIF is sent as it is (it would stop moving); a picture the browser cannot
decode (HEIC outside Safari) goes as a file.

**The outbox.** `Messenger.sendAttachment` seals the bytes, keeps the
ciphertext on the device and stores the message with its outbox entry in one
step, so the bubble is there at once, online or not. The outbox uploads,
then sends:

1. The ciphertext is written to the pending-uploads database
   (`lib/up/media/pending-uploads.ts`: IndexedDB `up-media.<org>.<user>`,
   store `pending`), keyed by a LOCAL attachment id: `att_` and 32 random hex
   characters, the server's shape, made up here.
2. The message and an outbox record are committed together. The record has
   `upload: { localId }`; the message's `attachment.id` is the local id.
3. The outbox's `upload` lane (its own, so a text typed afterwards is not
   held behind a 25 MB upload) uploads the ciphertext, writes the server's
   id into the stored message and the payload in one commit, deletes the kept
   ciphertext, and sends the message as any text is sent.
4. No connection, 5xx or 429: the entry waits and is retried with the
   outbox's backoff and on reconnect. A refusal (4xx): the message fails,
   the ciphertext is kept, and "Try again" uploads it. A message deleted
   before its upload is never uploaded.

What rests on the device is ciphertext; its key is in the message, in the
message store, which is sealed under a non-extractable key. The database is
deleted with the message database on sign-out and by the panic wipe, and on
each start anything whose message is gone is removed.

The sender's own copy shows without a download: the attachment cache is kept
by the ciphertext's digest, which is the same before and after the upload,
and a view asking for a local id is answered from the pending store.

**The stored format.** `OutboxRecord.upload` and `AttachmentRef.album` are
optional additions; stores written before them open unchanged, so there is
no version step.

## 4. Video (MD-3) and voice (MD-4)

- **Video.** A picked `video/*` file is shown in the preview with its first
  frame (a `<video>` seeked to 0.1 s and drawn to a canvas: the thumbnail,
  and the dimensions and length for the message). It is sent as it is: no
  transcoding in the browser, so the 25 MB limit is the limit, and the
  preview says so before sending. In the thread: the first frame with a play
  mark and the length; the file is fetched on tap, then plays inline in a
  `<video controls playsInline>` from a `blob:` URL (`media-src` already
  allows it), with a full-screen button. Recording from the camera uses the
  system's picker (`<input capture>`), so the web needs no camera permission
  of its own; the phone apps need HD-10's permission entries.
- **Voice.** While recording, a Web Audio analyser samples the loudness; the
  result is reduced to at most 64 bars and sent as `waveform`. A note
  without one (an older sender) gets its bars by decoding the audio once it
  is downloaded. The player is Up's own: play and pause, the bars as a
  seekable progress, the time, and a speed button (1×, 1.5×, 2×,
  remembered). Recording can be locked (hands-free), paused and listened to
  before sending or discarding. Opus in WebM or Ogg, or AAC in MP4 on
  Safari, as today.

## 5. Text: links, and the emoji picker (MD-5, MD-8)

- **Links.** Message text is split into text and addresses by a pure
  function (`http:` and `https:` only, and bare `www.`), and addresses are
  rendered as `<a target="_blank" rel="noopener noreferrer"
  referrerpolicy="no-referrer">`. Never `innerHTML`.
- **Previews are made by the sender.** While a link is in the composer the
  sender's device asks the edge for the page's title, description and
  picture (§6), shows the card above the composer with a way to dismiss it,
  and on send puts it inside the encrypted message as `preview`. The
  recipient's device renders the card from the message and contacts no one.
  The picture is fetched through the same route, reduced on the device to a
  thumbnail of at most 16 KiB, and carried inline. Settings has "Link
  previews" beside read receipts (on by default): off means this device
  never asks.
- **Emoji.** The full Unicode set as a data file generated from Unicode's
  `emoji-test.txt` by a script and committed (no runtime dependency, no
  network), loaded when the picker first opens so it costs the first paint
  nothing: categories, search by name, recent ones, skin tones, and "any
  emoji" for reactions behind a plus after the quick six. A reaction stays
  within its existing length limit, so the wire does not change.

## 6. The one new route: `POST /v1/link-preview` (MD-5)

On the edge, signed-in members only. It exists so the BROWSER never contacts
the linked site (the CSP forbids it, and it would show the site the member's
address), not so the server can read messages: it sees one address, from the
sender only, before the message exists.

Two calls, both with the address in the BODY (`{ "url": … }`), so it is never
in a path, a query or a request line:

- `POST /v1/link-preview` → `{ preview: { url, title, description?, site?,
  imageUrl? } | null }`, from the page's Open Graph tags, Twitter's, or its
  `<title>`; text only, lengths capped.
- `POST /v1/link-preview/image` → the picture's bytes, for the device to
  shrink to a thumbnail.

- **What the server learns:** that this account asked about this address at
  this time. It is not logged: no address, host or title in a log line, an
  analytics event or an error. Nothing is stored; nothing is cached.
- **What it refuses** (the host rule is the one bots-worker's webhook
  addresses use, now shared in `@saas/contracts/public-url`): anything but
  `http:` and `https:`; a port other than the scheme's own; credentials in
  the address; a host that is an IP literal in any spelling (dotted,
  decimal, hex, octal, IPv6, mapped) or a local name; the edge's own host.
  The name is then looked up, and if any of its addresses is private,
  loopback, link-local, carrier-grade or a metadata address, nothing is
  fetched. Redirects are followed by hand, at most three, each re-checked.
- **Limits:** 5 s in all, 512 KiB of HTML read, 2 MiB for the picture, only
  `text/html` and raster `image/*` accepted, a rate limit per session and
  per account (60 a minute each).

It is the edge's own route (no worker behind it), with its own tests
(`tests/api-edge/src/link-preview.test.ts`); it is in the retention page as
"nothing kept" and in the privacy policy as its own section.

## 7. The media view, storage and downloads (MD-6)

- **Per chat:** Contact info and Group info get "Media, links and files":
  three tabs over the chat's stored messages (read from the device, no
  server).
- **Kept media.** What is downloaded, and what a member sends, is kept on
  the device as ciphertext (`lib/up/media/kept-media.ts`: the `kept` store
  of `up-media.<org>.<user>`), at most 512 MiB, least recently used dropped
  first. The key that opens each one is in its message.
- **Storage:** Settings → Storage shows what is kept, per chat, with
  "Clear"; clearing removes copies, never messages.
- **Auto-download:** photos, voice, video and files each "always", "on
  Wi-Fi only" (where the browser says which network it is on) or "never"; a
  file that is not downloaded shows its size and a download press. The
  in-memory cache's bound and URL revocation stay HD-10's.

## 8. Backups with photos and files (MD-7)

up-backup's format already names an `attachment` record. MD-7 writes them:
for every message with an attachment, the file is fetched, opened with the
key in the message and written into the backup stream; on restore the bytes
go into the device's kept media, so a restored chat shows its photos with no
server copy. A message still waiting to upload is written with its bytes
from the pending store. The size is shown before backing up, and the option
stays off by default.

## 9. Words on the screen

Labels are in the components, to be moved to the catalogue by up-reach.
Nothing this epic stores is an English sentence: albums, previews and
waveforms are data, rendered at view time. The one stored label is the
pre-existing fallback `body` ("📷 Photo"), which exists for clients that
cannot show the attachment.
