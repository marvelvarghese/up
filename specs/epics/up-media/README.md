# Epic: up-media (prefix MD): photos, video, voice and links

**Sending a photo is the most common thing people do after sending text, and today Up sends one file at a time, at full size, the moment it is picked. This epic makes media feel finished: you see what you are about to send, you can send several at once, paste or drop them in, play a video in the chat, see a voice note's shape and speed it up, tap a link, and see what the chat's media costs you in storage. A backup carries the photos too.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **MD** (MD-1 to MD-8) |
| Mostly owns | `lib/up/attachments.ts`, `components/up/attachments.tsx`, the composer's attach path, new files under `lib/up/media/` and `components/up/media/`, `lib/up/backup/` |
| Migration numbers reserved | 360–369 (none expected) |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| MD-1 | See it before you send it: preview, several photos, sensible sizes | Picking photos opens a preview where they can be reviewed, captioned and removed before sending, several at once, at a sensible size. |
| MD-2 | Paste and drag-and-drop | A copied image or a dragged file lands in the same preview. |
| MD-3 | Video in the chat | A video shows its first frame and plays in the thread. |
| MD-4 | Voice notes with a shape and a speed | A voice note shows its waveform, plays at 1, 1.5 or 2 times, and recording can be locked and reviewed. |
| MD-5 | Links you can tap, with a preview | Addresses in messages are links, and a message with a link shows a title, a description and a picture. |
| MD-6 | Media, links and files of a chat; storage and downloads | Each chat has a media view, and Settings shows what Up stores on the device and controls what downloads on its own. |
| MD-7 | Photos and files inside a backup | A chat backup can carry the photos and files too, so a restore does not depend on the server still holding them. |
| MD-8 | A full emoji picker | The emoji picker has every emoji, search, recent ones and skin tones, and reactions can use any emoji. |

## Decisions taken (the owner can change any of them)

1. Everything stays encrypted on the device before upload, as attachments are today; thumbnails and waveforms travel inside the encrypted message.
2. Photos are resized to at most 2048 px on the long side and re-encoded (which also strips location and camera metadata) unless the person picks "Send as file".
3. Link previews are made by the sender's device and sent inside the encrypted message, so a recipient's device never contacts the linked site. The sender's device fetches the page through a small route on the edge that keeps no log of the address; previews can be turned off in Settings, and links are clickable either way (opening in a new tab with no referrer).
4. No third-party GIF or sticker service: both would tell a third party what people search for.

## Out of scope

Image editing beyond crop and rotate, GIF search, stickers, view-once media, live photos.

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
