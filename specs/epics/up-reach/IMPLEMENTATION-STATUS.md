# up-reach (RC): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| RC-4: Accessible to everyone | Merged | #108 |
| RC-5: Text size and chat background | Merged | #118 |
| RC-1: A catalogue for every string | Built; in review | #119 |
| RC-2: Hindi, Malayalam, Spanish and Arabic | Not started | |
| RC-3: Right-to-left | Not started | |

## RC-4: accessible to everyone

**What shipped**

- `specs/epics/up-reach/design.md`, for the whole epic.
- **Contrast on bubbles** (`lib/up/a11y/contrast.ts`, `styles/globals.css`,
  `tailwind.config.mjs`): a sender's name in a group is written in a
  lightness chosen for its hue and for the theme (the first that reaches
  4.6:1 on that theme's bubble); the time and ticks on an own bubble use a
  new `--up-bubble-own-meta` (5.2:1 light, 6.0:1 dark) and "not sent" a new
  `--up-bubble-own-danger` (5.4:1, 4.6:1). The light theme's
  `--muted-foreground` went from 46% to 42% lightness, which is what keeps
  secondary text at 4.5:1 on the thread's background and on a selected row.
- **Live regions** (`components/up/a11y/announcer.tsx`): someone else's new
  message in the open chat is read out with its sender; "… is typing…" is
  read out once. Own messages are not. An announcement's words leave the
  page when its message is deleted or changed, and after ten seconds.
- **The thread by keyboard** (`components/up/a11y/thread-keys.ts`): the
  thread is a focusable, labelled region; Up, Down, Home and End move
  between messages; Enter, the menu key or Shift+F10 on a message open its
  menu.
- **Full-screen layers on the Radix Dialog**
  (`components/up/a11y/overlay.tsx`): the image viewer, the album viewer,
  the profile-photo viewer, the Status viewer and the Status composer trap
  focus, close on Escape, return focus to what opened them, and have a
  Close button (the single-image viewer gained one).
- **Avatars** draw their initials with CSS instead of page text, so a link
  around an avatar no longer has text that differs from its name.
- **The unread divider** (up-flow FL-5) stays a list item with the separator
  inside it: a list may hold only items, which axe caught the day FL-5
  merged.
- **Checks**: `e2e/accessibility.spec.ts` (what the live regions say, the
  keyboard walk, focus in and out of a layer, and axe with the WCAG 2.0 to
  2.2 A and AA rules on a chat, Status and Settings in both themes) and
  `src/up/reach-contrast.test.ts` (all 360 hues, both themes, from the
  colours in `globals.css`). `@axe-core/playwright` is a new dev dependency
  of the console's test package.

**Departures**

- **Order.** The README puts RC-1 first and has it write `design.md`. The
  orchestrator reordered the epic to RC-4, RC-5, RC-1a, then RC-1b, RC-2 and
  RC-3, to keep the string conversion out of the other lanes' way while
  they were still adding screens. RC-4 writes `design.md`.
- **The audit's numbers were reproduced before the fix** and are kept in
  the unit test: 179 and 206 failing hues, 4.03 and 3.73 for times, 3.97 and
  2.58 for "not sent".
- **"Not sent" is held to the text ratio (4.5:1)**, not the 3:1 the
  contract allows an icon: it is a button a person has to find.
- **The light theme's secondary text got darker everywhere**, not only on
  bubbles: axe found it at 4.2 to 4.3:1 on the thread's background and on a
  selected chat row.
- **axe's scope** is the chat list with a chat open, Status and Settings.
  Sign-in, onboarding, the group and contact panes, Bot Studio and the
  dialogs are not scanned yet.

**Not verified**

- With a real screen reader. The live regions and the dialogs were checked
  by what is in the accessibility tree and where focus is, in Chromium;
  nobody listened to VoiceOver, TalkBack or NVDA read them.
- In the native apps' WebViews.
- axe does not measure text drawn by CSS (avatar initials: white on the
  person's colour at 42% saturation and 46% lightness) and those were not
  measured by hand.

## RC-5: text size and chat background

**What shipped**

- **Text follows the reader's text size.** A build step
  (`apps/web-console-next/postcss-font-rem.cjs`, in `postcss.config.mjs`
  after Tailwind) turns every `font-size` and `line-height` written in
  pixels into rem, so all of Up's text follows the root font size: the
  browser's or system's own setting by default, with nothing stored.
- **Settings → Appearance → Text size**: Small (90%), Default, Large (115%),
  Larger (130%), a percentage on the root font size, so it multiplies the
  system's setting instead of replacing it.
- **Settings → Appearance → Chat background**, one choice for the light
  theme and one for the dark, from six plain colours each
  (`lib/up/appearance.ts`). A choice replaces the thread's colour for that
  theme only.
- **Kept on the device** (`localStorage`, key `up.appearance.v1`, absent at
  the defaults), applied to `<html>` as data attributes that
  `styles/globals.css` reads; another tab follows. Nothing is sent.
- **Checks**: `src/up/reach-appearance.test.ts` (storage, unknown values,
  the stylesheet's rules generated from the same lists, every background at
  4.5:1 or better for secondary and accent text and 7:1 for body text, the
  build step) and `e2e/appearance.spec.ts` (the sizes of a message and of
  the small print before and after, the background per theme, a reload,
  axe on the settings page, back to default).

**Departures**

- **No component was edited to change its sizes.** The contract's "text
  size following the system setting" would otherwise have meant rewriting
  pixel sizes in every lane's files while they were still changing.
- **Controls grow and shrink with the text**, because spacing is in rem. At
  Small a 44 px touch target becomes about 40 px.
- **The choice appears a moment after the page**: the server's HTML is at
  the defaults and the device's choice is applied when the app starts, so
  a first paint at another size can be seen on a slow load.
- **No custom photo as a background**, only the plain colours: a photo
  would need checking against the text and bubbles on it.

**Not verified**

- iOS Dynamic Type and Android's font scale in the native apps: the web
  view's root size was not measured on a phone with the system text size
  changed.
- Inline styles with pixel font sizes (none were found in the chat screens)
  are not converted by the build step.

## RC-1: a catalogue for every string

**What shipped**

- **The wording** (`packages/contracts/src/i18n.ts`): a small ICU
  MessageFormat (values, `plural`, `select`), with `Intl.PluralRules` and
  `Intl.NumberFormat`. No new dependency.
- **Three catalogues**, plain JSON, keyed by component:
  `apps/web-console-next/src/lib/i18n/catalogues/en.json` (the messenger,
  sign-in, the landing page), `apps/bot-studio/src/catalogues/en.json` and
  `apps/notifications-worker/src/templates/catalogues/en.json` (the emails).
  `t(key, values)` words a sentence; `rich` draws one with marked words in it
  (`<b>…</b>`), so no sentence is cut around a link or a bold word. A key that
  does not exist is a type error.
- **Dates, times, sizes, numbers, country names and lists of names** take
  the app's language, in the device's own regional form of it.
- **Notices are data.** A disappearing-messages notice stores what the timer
  was set to instead of its sentence; group and call notices already did. The
  chat list's last message keeps what a notice or an attachment is worded from
  (`LastMessage.words`, optional), so the row is worded when it is drawn. A
  record from before keeps the sentence it was stored with.
- **The guard** (`tests/web-console-next/src/up/reach-strings.test.ts`): reads
  the syntax of every converted source and fails on words written in it, on a
  sentence given other values than it takes, and on a sentence nothing shows.
  A string that is not words is listed there with its reason.

**Departures**

- **The lanes' string modules** (`FLOW_STRINGS`, `GROUP_STRINGS`,
  `CALL_STRINGS`) are not proxies over their own English, as the design had
  it: each entry now reads the catalogue, so all English is in one file.
  Their call sites did not change.
- **An attachment's label on the wire stays English** ("📷 Photo", the body
  an older client shows). It is compared with when a message is drawn, so it
  has to be one fixed text; what a person sees is worded separately.
- **The emails are in English only.** Their words are in a catalogue, but
  nothing tells notifications-worker which language the reader has: that
  would be a server change, which this epic was not to make.

**Not converted**

- The baseline's admin console (`/orgs`, `/account` and the components only
  they use), the legal pages (out of scope), and the `/demo` page.
- Sentences the API writes in an error (`error.message`) are shown as they
  come, in English. The common ones are already worded in the app by code.
- The emoji's names, which the picker searches: Unicode's English ones.
- The service worker's one notification ("You may have new messages") and its
  no-network answer: RC-2.
