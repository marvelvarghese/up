# Epic: up-reach (prefix RC): Up in your language, readable by everyone

**Every word of Up is hard-coded English, and several parts of it fail people who use a screen reader or need more contrast. This epic puts every string behind a catalogue, ships Up in Hindi, Malayalam, Spanish and Arabic beside English, lays the app out right-to-left where the language needs it, fixes contrast and announcements, and lets people choose a text size and a chat background.**

## Status

| Field | Value |
|-------|-------|
| Status | Planned 2026-12-23, with the owner's go-ahead to build, merge and deploy |
| Cluster | **RC** (RC-1 to RC-5) |
| Mostly owns | every component's strings (which is why this epic runs last), new files under `lib/i18n/`, `styles/globals.css` |
| Migration numbers reserved | 420–429 (none expected) |
| Builds on | `up-messenger`, and the rules in [the programme](../PROGRAM.md) |

## Tasks

Each task is one pull request. Its contract, with what must be true when it is
done, is `tasks/<KEY>.TaskContract.yaml`. The first task also writes this
epic's `design.md`: the wire formats, the screens and what the server learns.

| Task | What | Goal |
|---|---|---|
| RC-1 | A catalogue for every string | No user-facing string is hard-coded; dates, numbers and plurals follow the locale. |
| RC-2 | Hindi, Malayalam, Spanish and Arabic | Up can be used in five languages, chosen from Settings or the device. |
| RC-3 | Right-to-left | In Arabic the whole app mirrors. |
| RC-4 | Accessible to everyone | Up meets WCAG 2.2 AA on its main screens. |
| RC-5 | Text size and chat background | A person can choose how big the text is and what is behind their chats. |

## Decisions taken (the owner can change any of them)

1. Runs after the other feature epics have landed: it touches every screen, and doing it earlier would collide with all of them.
2. Catalogues are plain JSON in the repository, bundled with the app (nothing is fetched from a translation service at run time). The language follows the device and can be changed in Settings.
3. Languages: English, Hindi, Malayalam, Spanish and Arabic. The translations are machine-drafted and marked as such in the status file until a native speaker reviews each.
4. Notices in a thread ("Asha added Ben") are stored as data and rendered in the reader's language at view time, with the person's current name.

## Out of scope

Translating messages, per-chat languages, the legal pages (they need a lawyer in each language).

## Read order

1. [the programme](../PROGRAM.md) · 2. this page · 3. `design.md` (written by the first task) · 4. `IMPLEMENTATION-STATUS.md`
