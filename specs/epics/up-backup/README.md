# Epic: up-backup (EP-8, prefix BK)

**Your Up chats can leave your phone with you. Settings → Chats → Backup
writes your whole history (chats, groups, contacts' names, and optionally
photos and files) into one `.upbackup` file encrypted with a passphrase you
choose, and hands it to you: a download in the browser, the share sheet on a
phone, so it goes to Google Drive, iCloud Drive, Files, a USB stick or an
email to yourself. On another device you sign in, pick the file, type the
passphrase, and your chats are there. Two devices side by side can skip the
file: the new one shows a QR code, the old one scans it, and the history
flows across, encrypted end to end through Up's relay.**

The design idea that keeps it safe is that a backup is history, not keys.
Up's chats are end-to-end encrypted per device; a backup never carries a
device's identity or session keys, so restoring it on a new device restores
what you could read, and the new device joins your chats as a new device the
way linking does today. Up's server never sees a backup's content: a file
never touches it, and a transfer passes through it as ciphertext under a key
only the two devices hold.

## Status

| Field | Value |
|-------|-------|
| Status | Proposed 2026-12-16. The owner chose files through the share sheet, not automatic Drive sync (Q1) |
| Cluster | **BK** (BK0–BK2) |
| Owner(s) | `apps/web-console-next` (backup, restore, transfer; the format) · `apps/mobile` (the share sheet and file picker) · `apps/messaging-worker` (the transfer relay) · `packages/contracts` + `packages/sdk` |
| Builds on | `up-messenger` (the sealed IndexedDB history, attachments in R2), `up-mesh` (the native app), `up-phone` (signing in on the new device) |
| Changes | A backup format, three Settings screens, one Durable Object route for transfers on messaging, two Capacitor plugins in the native app (`@capacitor/filesystem`, `@capacitor/share`). No migration |
| Decisions locked (proposed) | (1) A backup carries history, never device keys. (2) Passphrase-derived key (PBKDF2-SHA-256, 600,000 rounds, a random salt) and AES-256-GCM in 1 MiB chunks. (3) The file goes wherever the person sends it; Up keeps no backup copy. (4) Device-to-device transfer is a QR code carrying a one-time key; the relay sees only ciphertext. (5) Restore merges: it adds what's missing and never deletes |
| Gate | BK1: a backup made in one browser restores in another, with the passphrase, and a wrong passphrase fails cleanly |
| Shipped as | |

## Read order

1. `design.md` · 2. `implementation-plan.md` · 3. `risks-and-open-questions.md` · 4. `IMPLEMENTATION-STATUS.md`

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| BK0: the spec | this doc set (BK-1) | merged |
| BK1: a backup file | the format and export (BK-2), restore (BK-3) | a backup from one browser restores in another; on the phone it goes out through the share sheet and back in through the file picker |
| BK2: phone to phone | QR transfer through the relay (BK-4) | a new device scans nothing, shows a QR; the old device scans it; the history arrives |
