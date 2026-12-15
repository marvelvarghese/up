# up-backup: risks and open questions

## Risks

| # | Risk | Mitigation |
|---|---|---|
| BK-A | A weak passphrase lets someone who finds the file read it | Minimum length, a suggested five-word passphrase, 600,000 PBKDF2 rounds, and the screen says plainly that whoever has the file and the passphrase can read the chats |
| BK-B | A forgotten passphrase loses the backup | Said on the screen before backing up; Up cannot recover it, by design |
| BK-C | Large histories with attachments exhaust memory on a phone | Streaming in 1 MiB chunks both ways; the size is shown first |
| BK-D | A QR shown on screen is photographed by someone else | The transfer requires both devices signed in as the same user, lives 15 minutes, and takes one reader |

## Open questions and the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Drive / iCloud? | **Share sheet** (the owner's answer, 2026-12-16) |
| Q2 | Include attachments by default? | No: off, with the size shown, because it can be large |
| Q3 | Back up automatically? | No in v1 |
