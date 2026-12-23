# up-media (MD): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| MD-1: See it before you send it: preview, several photos, sensible sizes | Built; not live until merged | this pull request |
| MD-2: Paste and drag-and-drop | Not started | |
| MD-3: Video in the chat | Not started | |
| MD-4: Voice notes with a shape and a speed | Not started | |
| MD-5: Links you can tap, with a preview | Not started | |
| MD-6: Media, links and files of a chat; storage and downloads | Not started | |
| MD-7: Photos and files inside a backup | Not started | |
| MD-8: A full emoji picker | Not started | |

## MD-1: see it before you send it

**What shipped**

- `specs/epics/up-media/design.md`, for the whole epic: the new fields and
  what an older client shows, the screens, the link-preview route and what
  the server learns.
- **The preview** (`components/up/media/send-preview.tsx`). The paperclip's
  picker takes several files; what is picked opens in a preview and nothing
  is sealed or sent before "Send". Each item has its own caption (the text
  already typed becomes the first), remove, and for photos rotate, crop and
  "Send as a file". "Add more" picks again. At most 20 items a send; a file
  over 25 MB or an empty one is left out with a line saying so.
- **Sizes** (`lib/up/media/photo.ts`, `prepare.ts`). A photo is drawn with
  its rotation and crop at no more than 2048 px on the longer side and
  encoded as JPEG (quality 0.85), which leaves the file's metadata behind.
  "Send as a file" sends the picked bytes untouched. A GIF goes as it is; a
  picture the browser cannot decode goes as a file.
- **Albums.** Photos of one send carry `attachment.album` (`id`, `index`,
  `count`) inside the encrypted payload; each is still its own message. The
  thread folds neighbouring photos of one album into one bubble: a grid of up
  to four tiles ("+N" on the last), the captions under it, and a viewer with
  next and previous (`components/up/media/album.tsx`,
  `lib/up/media/albums.ts`). The sender's tiles show which photos are still
  going or did not go, with "try again" on a failed one.
- **The outbox uploads.** `Messenger.sendAttachment` no longer uploads
  before anything is stored. It seals, keeps the ciphertext on the device
  (`lib/up/media/pending-uploads.ts`, IndexedDB `up-media.<org>.<user>`) and
  stores the message with an outbox entry marked `upload`; the outbox's new
  `upload` lane uploads, puts the server's id into the stored message and
  the payload, then sends. With no connection the bubble is there at once
  with a clock, survives a reload, and goes when the connection returns. A
  refusal fails the message and keeps the bytes for "Try again". A message
  deleted before its upload is never uploaded.

**Touched in the shared files, and only this**

- `messenger.ts`: `sendAttachment`'s body; `uploadFirst` and `sweepUploads`
  beside it; two options on `sendText` (`id`, `upload`); three lines at the
  top of `deliver`; the `upload` lane; `retry` re-adds the upload.
- `message-store.ts`: one optional field, `OutboxRecord.upload`.
- `conversation.tsx`: the picker is `multiple` and opens the preview
  (`readPicked` moved to `lib/up/media/prepare.ts`); the thread's items go
  through `collapseAlbums`; the bubble renders `AlbumView` for an album.
- `wire.ts`: nothing (the album is validated in `attachments.ts`).

**Checks**

| Done when | Evidence |
|---|---|
| the picker accepts several files; a preview shows each with a caption field, remove, and for photos crop and rotate, before anything is sent | `tests/web-console-next/e2e/media-preview.spec.ts`, first test: four files picked, nothing uploaded and no bubble while the preview is open, one removed, one rotated (800 × 1200 arrives 1200 × 800), one cropped with the keyboard (900 × 900 arrives 450 × 900) |
| photos are resized and re-encoded on the device (metadata stripped) unless sent as a file | same file, second test: a 3000 × 2000 JPEG carrying 240 kB of incompressible Exif and application segments arrives 2048 × 1365 and its ciphertext is smaller than the metadata alone; sent as a file, the recipient's download is byte-for-byte the picked file. Geometry: `tests/web-console-next/src/up/media-send.test.ts` |
| several photos sent together show as one album | first e2e test, both sides: one bubble, three tiles, both captions, the viewer stepping through; `media-send.test.ts` for the fold, the split and the wire |
| an attachment picked offline is kept and sent from the outbox when the connection returns | third e2e test: uploads refused, the photo is in the thread with a clock, still there after a reload (shown from the kept ciphertext, no download), then uploaded and delivered when uploads work again; `media-send.test.ts`: kept as ciphertext, a new messenger over the same stores sends it, a text typed after it is not held up, a refusal fails and "Try again" sends, a deleted one is never uploaded |
| an e2e test sends three photos with a caption | first e2e test |

**Departures and gaps**

- The contract's "caption field" is one per item, not one for the album.
  The album bubble lists the captions in order under the grid.
- An album's bubble is its first photo's message: reply, react and "Delete
  for me" on the bubble act on that photo. Deleting it leaves the rest as
  the album. The other lanes own the bubble's menu; per-photo actions from
  the viewer are not built.
- The bubble's ticks are the first photo's; the tiles carry the clock and
  the failure mark for the others.
- If the tab closes between a finished upload and the commit that records
  it, the next start uploads again and the first object stays on the server
  until the account is deleted (it is the uploader's, so account deletion
  removes it).
- "Delete for me" on a message still uploading stops it from being sent at
  all. For a message that is not waiting on an upload the behaviour is as
  before.
- The attachment cache is now kept by digest instead of id (three lines in
  `AttachmentCache`), so the sender's copy survives the change from the
  local id to the server's. HD-10 (bounds, revoking object URLs,
  fetch-on-tap) is not done here and will touch the same class.
- No crop aspect presets, no free rotation, no drawing: out of scope.
- Video files go as files until MD-3; pasted and dropped files until MD-2.
- The phone apps use the same screens; not tried on a phone.

**Not verified**

- Firefox, WebKit and the two phone engines: CI runs them; here only
  Chromium was available.
- The orun CLI is not installed in this session: `orun validate` and
  `orun plan` were not run.
- Live on stage: after the merge.
