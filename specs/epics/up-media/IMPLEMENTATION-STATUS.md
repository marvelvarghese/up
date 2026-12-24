# up-media (MD): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| MD-1: See it before you send it: preview, several photos, sensible sizes | Live on stage 2026-12-23 | #75 |
| MD-2: Paste and drag-and-drop | Live on stage 2026-12-23 | #78 |
| MD-3: Video in the chat | Live on stage 2026-12-23 | #87 |
| MD-4: Voice notes with a shape and a speed | Live on stage 2026-12-23 | #90 |
| MD-5: Links you can tap, with a preview | Merged 2026-12-23 (`dedad71`), previews off by default | #110 |
| MD-6: Media, links and files of a chat; storage and downloads | Built; not live until merged | this pull request |
| MD-7: Photos and files inside a backup | Built; not live until merged | this pull request |
| MD-8: A full emoji picker | Built; not live until merged | this pull request |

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

**Live, 2026-12-23 (#75 merged as `4d742a0`).** The merge's run on `main`
deployed the console to stage (`stage · web-console-next` passed). Without
signing in: `https://up-web-console-next-stage.cookpool.workers.dev` serves
a workspace bundle that carries the build commit `4d742a0…` and the new
screens (the preview's and the album's markers are in it). Not done: sending
a photo as `up-test-a` to `up-test-b`; this session holds no way to sign in
as them, and sign-in codes are not to be read.

## MD-2: paste and drag-and-drop

**What shipped**

- **Paste.** A copied picture or file pasted into the composer opens MD-1's
  preview. A paste that also carries plain text stays a text paste: copying
  from a document or a spreadsheet puts a picture of the text on the
  clipboard beside it. A paste while the preview is open adds to it.
- **Drop.** While files are dragged over the window, the open chat's pane
  shows a dashed target ("Drop files here to send them") that lights up when
  the pointer is over the chat; dropped there, the files open the preview.
  Dropped anywhere else in Up they do nothing, and the browser is not left
  to open the file in place of the app. Folders are left out. Files dropped
  on the open preview are added to it.
- **Said, not only shown.** A polite live region that is always in the page
  takes the target's words while files are being dragged and is emptied
  afterwards. The visible target is hidden from the accessibility tree, so
  it is not read twice.
- `lib/up/media/incoming.ts` (pure: what a paste or a drop brings),
  `components/up/media/drop-zone.tsx` (the window's drag events, the target).
  In `conversation.tsx`: a ref on the composer's root, the hook, and an
  `onPaste` on the text field.

- **A race from MD-1, fixed here.** A photo deleted while it waited to
  upload could still be uploaded: the outbox read the message, the delete
  landed, and the upload went out. AC-2, merged meanwhile, starts the upload
  inside the queue deletes run in, which closes that gap. This adds the rest:
  "Delete for me" takes a waiting upload out of the outbox and drops its kept
  bytes, and a delete that lands while the bytes are on the wire is treated
  as AC-2's cancelled send (the uploaded object is deleted from the server,
  nothing is sent). `src/up/media-send.test.ts` holds an upload on the wire
  to show that case. The album test's stand-in server now gives each send
  its own instant: two landing in one millisecond were ordered by their
  random ids, which is what failed now and then. The file ran 30 times over
  with every core busy: no failure.
- **A one-in-128 assertion from MD-1, fixed here.** `media-preview.spec.ts`
  checked that stored ciphertext does not start with 0x89 or 0xFF; a random
  first byte is one of those once in 128. It now compares the whole PNG and
  JPEG signatures.

**Checks**

| Done when | Evidence |
|---|---|
| pasting an image into the composer and dropping files onto the thread both open the preview of MD-1 | `tests/web-console-next/e2e/media-drop.spec.ts`: a pasted picture opens the preview and a second paste adds to it; text with a picture beside it does not; two files dropped on the thread open the preview, are sent, and arrive. `src/up/media-incoming.test.ts` for the rules |
| the drop target is announced to screen readers and visible while dragging | same e2e test: the target appears over the chat's pane exactly, says its words, the live region carries them and is empty before and after; over the list it is shown but not lit, and a drop there sends nothing |

**Departures and gaps**

- The test fires the page's own `paste` and drag events with real files in
  a `DataTransfer`: no engine lets a test drive the system clipboard or a
  drag from outside the window. A real copy from another app and a real drag
  from the desktop were not tried.
- A person who cannot drag has the paperclip and paste; the announcement
  tells a screen-reader user what a sighted helper's drag will do.
- Phones: paste from the keyboard's clipboard strip goes through the same
  `paste` event where the platform sends one; not tried on a phone. There is
  no drag between apps on phones here.

**MD-2 after the merge.** Merged as `ccdbb7b`. On main, "Unit tests" passed
for that commit; the run that deploys the console to stage was still queued
when MD-3's pull request went up (the shared runners were more than half an
hour behind), so MD-2 was not looked at on stage then.

**MD-2's live check** (2026-12-23, 11:15 UTC, without signing in). Main's
runs for `ccdbb7b` all passed (CI with the stage and prod console deploys,
Messenger shell on five engines, Native app builds, Unit tests). The stage
console at `/w/…/c/…` serves a bundle built from `3016974` (a later commit
on main, which contains MD-2) with the drop target's words ("Drop files
here to send them") and the preview in it. Not signed in, so a paste and a
drop were not tried on stage.

## MD-3: video in the chat

**What shipped**

- **The marker.** A video is a `file` attachment whose type is `video/*`
  with `attachment.video = { durationMs }`, its first frame as `thumbnail`
  and its `width` and `height`, all inside the encrypted payload. A client
  from before MD-3 shows a file row with a download link, and the label
  "🎥 Video (0:12)" as its text. A malformed marker is dropped and the file
  kept.
- **Before sending** (`lib/up/media/video.ts`, the preview). A picked video
  is decoded just far enough to know its size and length and to take a frame
  0.1 s in. The preview plays it and says, under it, its length and "12 kB
  of the 25.0 MB a video can be. It is sent as it is: Up does not shrink
  videos." A video over the limit is left out, with its size and that
  reason, before anything is uploaded. A video this browser cannot decode
  still goes as a video, without a first frame (the other person's browser
  may play it), and the preview says so.
- **In the thread** (`components/up/media/video.tsx`). The first frame with
  a play button, the length and the size. Nothing is downloaded until play
  is pressed; then the file is fetched once, checked against its digest,
  decrypted and played in place from a `blob:` URL with the browser's
  controls, with a full-screen button (the iPhone's own player where that is
  all there is). If the browser cannot play it, the bubble says so and
  offers to save it.
- `Messenger.sendAttachment` takes `AttachmentSource` (the bytes and
  whatever describes them) and passes it through `validateAttachmentRef`,
  so a new descriptive field no longer needs a change in `messenger.ts`.

**Checks**

| Done when | Evidence |
|---|---|
| a video attachment carries an encrypted thumbnail and duration, shows them in the bubble, and plays inline (and full screen) after download and decryption | `tests/web-console-next/e2e/media-video.spec.ts`: a real two-second clip; the recipient sees the 160 × 120 first frame as a `data:` picture and "0:02" with no download; play fetches once, the player's source is a `blob:`, its size is 160 × 120, its length 2 s, its time advances; full screen makes the video the full-screen element. `src/up/media-video.test.ts`: the marker on the wire, through the outbox, and what is dropped |
| the 25 MB cap is explained before upload, with the video's size shown | same e2e test: a 26 MB video is left out with "26.0 MB. A video can be at most 25 MB…" and nothing is uploaded; one that fits shows "12 kB of the 25.0 MB a video can be" |

**Departures and gaps**

- No transcoding or shrinking: a phone's minute of 4K does not fit, and the
  preview says why. Shrinking in the browser would need WebCodecs and a
  muxer; not built.
- A video's own sound plays; there is no mute-by-default, no picture-in-
  picture control of ours and no scrubbing preview.
- Fetch-on-tap here is the video's own; photos, files and voice notes still
  load as before until HD-10 and MD-6.
- Recording a video from inside Up is the system picker's camera (phones);
  the web has no camera permission (`camera=()`), and the phone apps need
  HD-10's permission entries. Not tried on a phone.
- The test picks the clip the engine says it can decode (Playwright's
  Chromium has no H.264; its WebKit depends on the platform). On an engine
  that decodes neither, the test checks the other path: no first frame, and
  "This browser can't play this video" with "Save it".

**MD-3 after the merge.** Merged as `a0b5576`. On main, "Unit tests" and
"Dependency audit" passed for that commit; the run that deploys the console
was still queued when MD-4's pull request went up, and stage served a build
of `035456c`, from before it.

**MD-3's live check** (2026-12-23, 12:35 UTC, without signing in). Main's
runs for `a0b5576` all passed (CI with the stage and prod console deploys,
Messenger shell on five engines, Native app builds, Unit tests, Dependency
audit). The stage console serves a bundle built from `a0b5576` with the
video bubble and the preview's "does not shrink videos" line in it. Not
signed in, so no video was sent on stage.

## MD-4: voice notes with a shape and a speed

**What shipped**

- **Recording** (`components/up/media/voice-recorder.tsx`). A tap on the
  microphone records hands-free; pressing and holding records until the
  button is let go, which sends, unless the finger slides up to the lock
  shown above the button, which makes it hands-free. Enter or Space on the
  button starts hands-free (a keyboard has no "hold"). While recording the
  composer shows a timer, a live level (a Web Audio analyser on the
  microphone's stream; the same readings become the note's shape), discard,
  and when hands-free: pause and resume (a pause is not part of the note),
  and "stop and listen". The finished note can be played, with its shape and
  the time left, and seeked, before it is sent or discarded. Fifteen minutes
  stops by itself and waits to be listened to.
- **The shape.** `attachment.waveform`: base64 of at most 64 bytes, one
  loudness per bar, inside the encrypted payload, on voice notes only
  (`lib/up/media/waveform.ts`). A bad one is dropped and the note kept. A
  note from an older client is drawn as a flat line.
- **Playing** (`components/up/media/voice.tsx`,
  `lib/up/media/voice-playback.ts`). Up's own player: play and pause, the
  shape as a slider (press, drag or arrow keys), the time left, and a speed
  button: 1×, 1.5×, 2×, the same for every note and remembered on the device.
  One audio element for the whole app, so two notes never play at once and,
  when one ends, the next voice note below it in the chat starts by itself.
- **Fetched on play.** A voice note's file is no longer downloaded when its
  bubble appears; it is fetched, checked and decrypted when first played.
- The old `useVoiceRecorder` and the `<audio controls>` branch are gone from
  `components/up/attachments.tsx`. In `conversation.tsx`: the recorder hook,
  `VoiceBar` in place of the old recording row, `VoiceButton` in place of the
  old button, and the emoji and paperclip buttons step aside while a note is
  being recorded, so the bar has room on a phone.

**Checks**

| Done when | Evidence |
|---|---|
| recording shows a live level and a timer, can be cancelled, and can be locked hands-free; the note can be played back before sending | `tests/web-console-next/e2e/media-voice.spec.ts`, with a tone made by Web Audio as the microphone: the timer runs, the meter reads above silence, pause holds the timer, stop leaves a note that plays before anything is uploaded; a held press shows the lock and sends on release; a held press slid up locks and goes on with no finger down; discard sends nothing |
| a received note shows its waveform and remaining time, plays at 1×, 1.5× and 2×, and continues with the next note in the chat | same test, the recipient: forty bars of different heights drawn across the bubble, nothing fetched until play, the speed button cycling 1×, 1.5×, 2× on both notes and kept in storage, the first note playing with its position moving, then the second starting by itself, then nothing. `src/up/media-voice.test.ts` (15 tests): the waveform's reduction and checks, one note at a time, speed kept across notes, the next note following, seeking, errors, a slow fetch not overriding a newer press |

**Departures and gaps**

- design.md said a note without a waveform would get its bars by decoding
  the audio after download. Not built: the page's policy forbids reading a
  `blob:` back, and taking the bytes from the attachment cache is HD-10's
  ground. Such a note shows a flat line.
- "Continues with the next note" means the next voice note below in the
  thread that is on screen, whoever sent it; it does not load older pages
  and does not cross chats.
- No "listened" mark, no raise-to-ear, no playing while the chat is closed
  (leaving the chat stops the note).
- Recording uses whatever the browser's MediaRecorder writes (Opus in WebM
  or Ogg; AAC in MP4 on Safari), as before. A browser that cannot play the
  other's format shows "Couldn't play".
- **One microphone for voice notes and calls (up-calls).** While a call
  rings or is connected the composer has no microphone button, so no note
  can be started. A note that is being recorded when a call begins stops
  there and waits to be listened to (sent or discarded afterwards); nothing
  is sent by itself and the microphone is let go. Placing a call while a
  note waits to be listened to is allowed: by then the recorder has released
  the microphone. `e2e/media-voice.spec.ts` has the test.
- **Safari, the iPhone and the phone apps: never run.** Recording, the
  shape, the speed and listening before sending have never been run on
  Safari's engine, so not on an iPhone and not in the iOS app's web view,
  which is where most people will use them. `apps/mobile/docs/runbook.md`
  ("Check voice notes") lists the real-phone checks, including a note
  recorded on each platform playing on the other.
- **Where voice notes cannot work.** A browser with no `MediaRecorder` (or
  no way to ask for the microphone) gets no microphone button at all:
  nothing is shown that cannot work, and nothing explains why either. A note
  whose format this device cannot play (Safari records MP4/AAC, Chrome and
  Firefox WebM/Opus) keeps its bars, length and play button and says
  "Couldn't play" under them when pressed; it does not say that the format
  is the reason, and offers no way to save the file. Making that message
  plain is taken into MD-5's pull request.
- **Where the voice tests really run: Chromium only (desktop and phone
  size).** Three of the five engines skip them, each for a measured reason:
  - *WebKit, desktop and phone size.* Playwright's WebKit build on the CI
    machine has no `MediaRecorder`, so Up shows no microphone button there
    and both voice tests skip. Real Safari has one. So recording, the meter,
    listening before sending, sending and playback of a voice note are not
    checked by any test on Safari's engine, and nobody has tried them in a
    real Safari or on an iPhone.
  - *Firefox.* On the CI machine Firefox never starts an audio context: the
    test's stand-in microphone (a Web Audio tone) stays "suspended" after it
    is resumed (opening Firefox's autoplay preferences made no difference,
    so they are not kept). The main voice test measures that (the tone's
    context is not "running" half a second after it starts) and skips with
    that reason. The second test, which needs no sound, does run there: a tap
    starts a hands-free recording, the tap's own late click does not send
    it, the timer runs, the meter reads a level, pause holds the timer,
    discard sends nothing. The meter, the note's shape, listening before
    sending, sending by hold and by lock, and playback of a recorded note
    are not checked on Firefox, and nobody has recorded a voice note in a
    real Firefox with a real microphone.
  - A unit test shows a meter that never hears anything gives a flat shape
    rather than a broken one, whatever the engine.
- A bug Firefox's run found, fixed here: the click that ends the tap which
  started a recording could arrive after the recorder had started (Firefox
  delivers it in a later task than the release), when the button already
  read "Send", and an empty note was sent at once. The button now ignores
  the click that belongs to that press. The test makes the click arrive
  late in any engine; without the fix it fails in Chromium too.
- AC-3/AC-4 made a photo or file whose upload was deleted say "No longer
  available". A voice note (and MD-3's video) in that state says "Couldn't
  play" (or "Couldn't open this video") when played: the reason is not
  carried through the player yet.
- The test's microphone is a real audio stream but not a real device, and
  the test skips itself in an engine with no MediaRecorder (where Up shows
  no microphone button at all). The phone apps declare no microphone
  permission until HD-10; nothing here was tried on a phone, and holding and
  sliding were driven with a mouse, not a finger.

**MD-4's live check** (2026-12-23, 17:25 UTC, without signing in). On main
for `d6c4b07`: Unit tests, Native app builds, Dependency audit and the run
that deploys the console all passed; the five-engine run was still going.
The stage console serves a bundle built from `d6c4b07` with the recorder,
the lock and the speed button in it. Not signed in, so no voice note was
recorded or played on stage, and none has been on a phone.

## MD-5: links you can tap, with a preview

**What shipped**

- **Links in text** (`lib/up/media/links.ts`, `LinkedText`). Web addresses
  (with a scheme, or starting `www.`), email addresses and phone numbers in
  a message are links. Web links open in a new tab with `rel="noopener
  noreferrer nofollow"` and `referrerpolicy="no-referrer"`. Only `http:`,
  `https:`, `mailto:` and `tel:` targets are ever made, built from what
  matched; the text itself is rendered as text. Dates, times, decimals and
  version numbers are not taken for phone numbers.
- **The preview is the sender's.** While a link is in the composer (after
  0.6 s without typing) the device asks the edge for the page's title,
  description, site and picture, shrinks the picture to a thumbnail of at
  most 16 KiB, and shows the card above the composer with a button to send
  without it. On send the card travels as `preview` inside the encrypted
  text payload. The recipient's device draws it from the message: its
  picture is a `data:` image, and it makes no request to the site or to the
  preview route.
- **The route** (`apps/api-edge/src/link-preview.ts`,
  `link-preview-facade.ts`): `POST /v1/link-preview` and
  `POST /v1/link-preview/image`, on the edge itself, for a signed-in person,
  with the address in the body. What it refuses, caps and does not log is in
  `apps/api-edge/docs/architecture.md` and design.md §6.
- **The shared rule.** `@saas/contracts/public-url`: `isPublicHostname` (a
  public name, never an address literal or a local name) and
  `isPublicAddress` (for an address a name resolved to). bots-worker's
  `webhookProblem` now calls `isPublicHostname` instead of its own copy.
- **The switch.** Settings → Privacy has "Link previews", under Blocked
  people. It is off until turned on; off, this device never asks. Cards other people send still show.
- `packages/sdk`: `client.links.preview(url)` and `.image(url)`;
  `Transport.requestBinary` can POST a JSON body.
- The retention page says the route keeps nothing; the privacy policy has a
  "Link previews" section.

**Touched in the shared files**

- `wire.ts`: `TextPayload.preview`, checked in `decodePayload` (a bad one is
  dropped). `message-store.ts`: `StoredMessage.preview`. `messenger.ts`:
  `sendText` takes and stores `preview`; `retry` and the receive path carry
  it. `conversation.tsx`: the bubble's text goes through `LinkedText`, the
  card is drawn above it, and the composer has the preview hook.
  `settings.tsx`: one panel.
- `apps/bots-worker/src/handlers/bot-api.ts`: three lines of `webhookProblem`
  replaced by the shared call (so a merge redeploys bots-worker).

- **A voice note this device cannot play says so** (asked for with MD-4).
  The player now knows why a note failed: its file is no longer on the
  server ("No longer available", the same words as for a photo or a file),
  it could not be fetched ("Couldn't play"; pressing again tries again), or
  this device has no player for the format the other one recorded ("This
  device can't play this voice note." with "Save it", which hands the
  decrypted file to the browser's downloads as `voice-note.m4a`, `.webm` or
  `.ogg`). `src/up/media-voice.test.ts` covers the three reasons.

- **What the edge will not fetch, beyond the address rules.** Itself, and
  on `workers.dev` any host under its own account's subdomain (the console,
  the other environments' edges). The name is looked up before the
  connection, not by it; against a name that changes its answer in between,
  the hold is Cloudflare's: its edge refuses a Worker's fetch to an address
  literal and to a name that resolves to a private, loopback or link-local
  address or to Cloudflare's internal ranges, when it connects. The lookup
  itself goes to Cloudflare's DNS-over-HTTPS resolver, which therefore
  learns the host name (not the path) of a link being previewed.

- **After the independent security read** (same pull request). The page
  parser no longer uses patterns that cost the square of a hostile page's
  length: it scans for tags by hand, reads only the head, looks at no more
  than 4 KB of any one value and 2 KB of any one tag, and a test holds ten
  hostile 512 KiB pages to under 50 ms each. The deployment's own hosts are
  refused by configuration too (the account's `workers.dev` subdomain and
  the console's custom domain), whatever name the edge was reached on. The
  route fails closed when the rate limiter cannot count (no binding, or an
  error): it fetches nothing and has nothing to show, where every other
  route fails open. A card never shows a sender-supplied site name that
  reads as a host other than the link's own. A page's picture is measured
  from its header and not decoded above 24 megapixels.

**Checks**

| Done when | Evidence |
|---|---|
| URLs, email addresses and phone numbers in message text are clickable; links open in a new tab with no referrer | `tests/web-console-next/e2e/media-links.spec.ts`: three links in one message on both sides, with `target`, `rel` and `referrerpolicy` checked. `src/up/media-links.test.ts`: what is and is not a link, and that no other scheme can come out |
| the sender's device builds the preview and sends it inside the encrypted message; the recipient's device makes no request to the linked site | same e2e test: the sender's two calls to the edge are the only preview calls; the recipient's card has the title, description, site and a `data:` picture of at most 16 KiB, and none of the recipient page's requests went to the site, its picture host or the preview route |
| the edge route refuses private and local addresses, follows no redirect to them, caps size and time, is rate-limited per account, and logs no address | `tests/api-edge/src/link-preview.test.ts` (108 tests): sixty spellings refused; names that resolve inside refused with nothing fetched; redirects to literals, local names, other ports and inside-resolving names not followed; three redirects at most; 512 KiB and 2 MiB caps; the deadline; 401 without a session with nothing fetched; the 61st request of an account across three sessions is 429; and every console method captured while the route handles nine kinds of request five times over shows no address, host, path or title |
| Settings has a switch to stop making previews | same e2e test: off, a typed link causes no call in 1.5 s and the message goes without a card |

**Departures and gaps**

- **A typed link is fetched before it is sent, and a one-time link is used
  up.** The composer asks for the preview 600 ms after the address stops
  changing, before Send. The edge then GETs the page, so a link that works
  once (a magic sign-in link, an unsubscribe or confirmation link) is
  consumed by the edge, whether or not the message is ever sent. The
  setting's text and the privacy page say so. Not changed here; whether
  previews should wait for Send is the owner's call.
- **Off by default.** No device makes previews until its person turns
  them on in Settings → Privacy; shipped that way because of the point
  above, until the owner says otherwise.
- The edge hands on AVIF pictures, but the device reads a picture's size
  from its header before decoding it and knows only PNG, JPEG, GIF and
  WebP: a page whose picture is AVIF gets a card without a picture.
- In a message that carries an @-mention (up-actions AC-6) the text is drawn
  by the mention code, and web addresses in it are not made into links yet.
- design.md first said `GET /v1/link-preview?url=…`. It is a POST with the
  address in the body, so the address is never in a request line; design.md
  is corrected.
- A message with an attachment carries no preview (the caption's links are
  still links).
- The name lookup uses Cloudflare's DNS-over-HTTPS resolver, so that
  resolver (the same company that runs the Workers) sees the host name. A
  lookup and the connection that follows are separate, so a name that
  changes its answer between the two is stopped by Cloudflare's network not
  routing to private space, not by this code.
- The edge identifies itself as `UpLinkPreview/1.0`. Sites that answer only
  known preview bots show no card.
- Previews are made for the first web address in a message only, and only
  in end-to-end encrypted chats (not bot chats).
- An edited message (AC-1) keeps its card while the address is still in the
  text, and loses it otherwise; editing does not make a new card.
- The outbound fetch itself was exercised only against stand-ins. On stage:
  after the merge, with a public page.

## MD-6: media, links and files of a chat; storage and downloads

**What shipped**

- **"Media, links and files"** (`components/up/media/chat-media.tsx`,
  `lib/up/media/media-index.ts`). Contact info and group info have a row
  that opens it for that chat (`/w/{workspace}/c/{chat}/media`): three tabs
  with counts. Media is a grid of the chat's photos and videos (a photo
  opens in the viewer, stepping through all of them; a video opens to play);
  Links lists the web addresses in the chat's messages, with the preview's
  title and picture where the message carried one; Files lists files and
  voice notes with who sent them and when. It is read from the history on
  this device, a page at a time; the server is asked nothing to list it.
- **Kept on the device** (`lib/up/media/kept-media.ts`). What is downloaded
  is kept, as the ciphertext it arrived as, in the `kept` store of the
  member's media database (`up-media.<org>.<user>`, now version 2), and what
  a member sends is moved there when its upload finishes. Opening a chat
  again downloads nothing. At most 512 MiB; past that the least recently
  used are dropped.
- **Settings → Storage** (`components/up/media/storage-settings.tsx`, a new
  section between Chat backup and Workspace). The total kept, a row for each
  chat with its size and item count and "Clear", a row for what belongs to
  messages no longer on the device, how many attachments are waiting to be
  sent, and what the browser says the whole site uses. Clearing removes the
  kept copies only: the messages stay and the media downloads again when
  opened.
- **Download by itself.** Photos, voice notes, videos and files each have
  Always, On Wi-Fi only, Never (defaults: always, always, Wi-Fi, Wi-Fi),
  kept per member on the device. What is held back shows its preview, its
  size and a download button: one press fetches that item (a file is saved
  as soon as it arrives). Something already on the device is shown whatever
  the setting says. Voice notes and videos allowed by the setting are fetched
  ahead, so play does not wait; they still play only on a press.

**Touched in the shared files**

- `routes.ts`: the `storage` settings section and the `media` chat panel.
  `settings.tsx`: the section's icon, tile, group and body.
  `contact-info.tsx`: the panel's third face and the row. `group-info.tsx`:
  the row. `messenger.ts`: one line (a finished upload is kept, not deleted).
  `attachments.ts`: `AttachmentCache.has`. `components/up/attachments.tsx`:
  the download function reads and writes the kept store; photos and files
  obey the setting.

- **Kept media follows its message** (`lib/up/media/kept-sweep.ts`). What
  this device keeps of a photo or a file is dropped once no stored message
  carries it: a disappearing message that expired, a message deleted here,
  one deleted for everyone (AC-2 leaves a stub without the attachment), a
  chat removed. One sweep does it, a second after the messenger reports a
  removal or a delete-for-everyone and once after start; something kept in
  the last ten seconds is left for the next look. `forgetKeptMedia(kept,
  ids)` is the direct call for code that already knows the ids. One line in
  `messenger-provider.tsx` starts it.
- **Panic wipe.** The media database is closed and deleted by name through
  the wipe's own hook (`wipeMediaDatabases`), so it goes too in a browser
  that cannot list its databases, where the wipe otherwise deletes only the
  names it knows.

**Checks**

| Done when | Evidence |
|---|---|
| contact info and group info open "Media, links and files" for that chat | `tests/web-console-next/e2e/media-storage.spec.ts`: from contact info, the panel counts 2 media, 1 link, 1 file, shows both photos, opens one, lists the link (new tab, no referrer) and the file, with no new request; from group info, the same panel for the group. `src/up/media-storage.test.ts`: the index over a 450-message history, three pages, newest first |
| Settings → Storage shows the space used on this device by chat, and can clear a chat's downloaded media | same e2e test: after a reload nothing is fetched again; Storage shows one chat, "3 items", and a total equal to the bytes the server holds for them; Clear empties it; the chat then shows previews with sizes and fetches again only when asked |
| Settings → Storage has auto-download choices for photos, voice, video and files (always, on Wi-Fi only, never) | same e2e test: the four defaults; photos and files set to Never and still so after a reload; a held photo shows "Download photo, N kB", one press fetches that photo alone; a held file is fetched and saved by one press. Unit: the rule for each choice on Wi-Fi, mobile data and "does not say" |

**Departures and gaps**

- "On Wi-Fi only" depends on the browser saying which network it is on.
  Chrome on Android does; desktop browsers and Safari do not. Where it is
  not said, "On Wi-Fi only" downloads, unless the browser reports data
  saving. The section says this in words. The phone apps would need the
  Capacitor Network plugin to know; not added.
- The per-chat sizes are worked out when Storage is opened, by reading every
  chat's history on the device; on a very long history that takes a moment
  (it shows "Adding it up…").
- The size is of ciphertext (the file padded to 4 KiB, plus 28 bytes), which
  is what occupies the device.
- A changed setting applies to bubbles shown afterwards, not to ones already
  on screen.
- The in-memory cache of opened attachments (object URLs) is still unbounded
  and never revoked: that is HD-10's. The 512 MiB bound here is on the
  kept ciphertext.
- The media database went from version 1 to 2 (a second object store). A
  device that had version 1 is upgraded in place; that upgrade was exercised
  only by Chromium creating version 2 fresh.
- Links are found by reading message text, so a link in a message that was
  deleted for me, or that disappeared, is not listed.

## MD-7: photos and files inside a backup

**What shipped**

- **"Include photos and files"** in Settings → Chat backup, off unless
  asked for. Turned on, it says how many there are and about how much they
  add, and that any not on the device are downloaded first; while the
  backup is written it counts them; the result says how many went in, how
  many could not be fetched any more, and the file's size.
- **In the file.** After each message's line come its attachment's lines:
  `{"t":"attachment","v":{id, part, of, bytes}}`, pieces of at most 512 KiB
  of the attachment's CIPHERTEXT, as the server and the device hold it. The
  key is in the message's line, in the same encrypted backup, so nothing is
  decrypted on the way. Bytes come from the device when it has them (kept
  media, or still waiting to upload) and from the server otherwise, checked
  against the message's digest. An attachment two messages share is written
  once. The file's version is still 1: a reader that does not know the line
  skips it.
- **Streams, both ways.** Writing: every sealed unit (about a megabyte)
  becomes a `Blob` as it is made, and the file is a `Blob` of those, which
  the browser holds outside the page's memory; no unit is much over a
  megabyte even for a 25 MB file. Reading: `readBackupStream` opens the file
  a unit at a time with `Blob.slice`; the restore holds the history's text
  and one attachment at a time.
- **Restore.** Each attachment, once its pieces are together, goes into the
  device's kept media (MD-6). The chat then opens every photo, video, voice
  note and file from there, with no request to the server, whatever the
  auto-download setting says. If the file turns out damaged or cut off
  further on, what was placed is taken off again and no message is added.
  Another account's backup is refused at the header, before anything is
  placed.
- `readBackup` (the whole-file reader the device-to-device transfer uses)
  is now a thin wrapper over the streaming reader and passes attachment
  lines over.

**Touched in the shared files**

- `messenger.ts`: `backupHistory` takes options, and `backupAttachmentTotals`.
  `lib/up/backup/format.ts`, `history.ts` and
  `components/up/backup-settings.tsx` are this lane's.

**Checks**

| Done when | Evidence |
|---|---|
| Chat backup offers "Include photos and files"; the writer streams, so a large backup does not have to fit in memory | `tests/web-console-next/e2e/media-backup.spec.ts`: the switch is off, then shows "3 photos and files, about …"; the backup reports 3 written, fetching only the one not on the device. `src/up/media-backup.test.ts`: a 1.6 MB file becomes four pieces and no unit handed to the writer's sink is over 1.8 MiB |
| a restore from such a backup opens every photo with no request to the server; a backup without media restores as today | same e2e test: a second device signed in to a server that has never held the files restores "3 messages in 1 new chats, with 3 photos and files"; both photos show at full size, the viewer opens one, the file is ready, Storage counts 3 items, and that server saw no attachment request at all. Unit: every restored attachment opens with its message's key to the original bytes; a backup without media has the same lines as before and the existing backup tests pass unchanged |

**Departures and gaps**

- up-backup's design had an attachment line holding the decrypted file with
  its type and name. It holds ciphertext pieces instead (less work, and the
  type and name are already in the message); that page is corrected.
- "Does not have to fit in memory" rests on the browser keeping `Blob`s off
  the page's heap, which Chromium, Firefox and Safari do, on disk when
  large. Up does not write to a file handle directly (that needs the File
  System Access API, which only Chromium has). One attachment (at most
  25 MB) is in memory while it is being written or restored.
- The kept media is bounded at 512 MiB (MD-6): a restore that brings more
  than that keeps the most recently placed and drops the rest, which then
  fall back to the server's copy.
- A message that was still waiting to upload when the backup was made is
  written with its bytes, and shows on the new device, but is not sent from
  there: the outbox is not part of a backup (up-backup's rule).
- The device-to-device transfer (BK-4) still carries no photos.
- Not tried on a phone (the share sheet with a large file), nor with a
  backup of hundreds of megabytes.

## MD-8: a full emoji picker

**What shipped**

- **The whole set.** `lib/up/media/emoji-data.ts` is generated by
  `apps/web-console-next/scripts/generate-emoji.mjs` from Unicode's
  `emoji-test.txt` (Emoji 16.0): 1,906 emoji in Unicode's nine categories,
  each with its name; 47 kB, about 17 kB compressed. It is one of the app's
  own chunks, loaded the first time a picker opens: no dependency, nothing
  from a third party, nothing on the first paint.
- **The picker** (`components/up/media/emoji-picker.tsx`,
  `lib/up/media/emoji.ts`), in place of the grid of 36: a search field
  (every word typed has to start a word of the name, in any order; a handful
  of everyday words such as "lol" and "thanks" are known too), nine category
  tabs, three rows of recents first (the old 36 until a member has used
  their own), and a row of six skin tones whose choice is remembered. Each
  emoji is a button whose text is the emoji, so a screen reader says its own
  name; the Unicode name is its tooltip. Arrow keys move through the grid;
  Escape closes.
- **Skin tones are made, not listed**: the modifier goes after the first
  code point, in place of a variation selector there. The generator checks
  that rule against every single-tone variant Unicode lists (316 fit) and
  writes out the five forms of the 7 it does not fit. Mixed-tone couples are
  not offered.
- **Reactions.** The six quick ones are where they were; a "+" after them
  opens the same picker in a dialog, and the emoji chosen is the reaction.
  Every emoji in every tone fits in the reaction's existing 16-unit limit
  (the longest is 15), which the generator and a test both check, so the
  wire format did not change and an older client shows the reaction as it
  shows any other.

**Touched in the shared files**

- `conversation.tsx`: the composer renders `EmojiPicker` where the grid of
  36 was (the `EMOJI` list is gone); the reaction row gains the "+" and the
  bubble a dialog; `QUICK_REACTIONS` moved to `lib/up/media/emoji.ts`.

**Checks**

| Done when | Evidence |
|---|---|
| the picker lists the full emoji set by category with search, recents and skin tones, without loading anything from a third party | `tests/web-console-next/e2e/media-emoji.spec.ts`: nine tabs, more than 1,850 emoji counted across them, a search that finds one and inserts it, "no emoji by that name", a tone chosen and applied (👋🏽) and still chosen after reopening, recents led by what was just used, arrow keys and Escape, and every request the page made was to the app or its API. `src/up/media-emoji.test.ts`: each emoji once and one grapheme, in every tone; the search's rules; the recents; the tone rule against known forms |
| a reaction can be any emoji; the six quick ones stay one tap away | same e2e test: the menu shows the six and a "+"; an otter chosen from the picker becomes the reaction on both sides; a quick one is then one press from the menu. Unit: the longest emoji in any tone round-trips as a reaction payload |

**Departures and gaps**

- Search is over Unicode's English names plus about thirty everyday words,
  not the full CLDR keyword lists (which would roughly triple the data), and
  not other languages: up-reach's to extend.
- An emoji newer than the device's font shows as the system draws it (a box
  on an old phone); the picker does not hide what the device cannot draw.
- The skin tone applies to the starting recents and to the categories; an
  emoji already used in one tone keeps that tone in the recents.
- Couples and handshakes with two different tones, and the "component"
  characters (hair, tone swatches themselves), are not offered.
- `emoji-test.txt` itself is not in the repository (640 kB); the script's
  header says where it comes from and how to regenerate.
- The picker opens upwards from the composer and is at most the screen's
  width; on a phone the system's own emoji keyboard remains the quicker way
  to type one.
