# up-reach (RC): design

Up in the reader's language, readable by everyone. This page covers the
whole epic. It was written with RC-4, which was built first (see "Order").

Nothing in this epic changes what the server stores or learns. A person's
language, text size and chat background are settings of the device they are
on: they are kept in that browser's storage, never sent, and so differ per
device until the person sets them again. Messages are never translated.

## Order

The README lists RC-1 first and says the first task writes this page. The
orchestrator changed the order while other lanes were still adding screens:
**RC-4, RC-5, RC-1a, then RC-1b, RC-2, RC-3**. RC-4 and RC-5 touch few
lines of the shared files; RC-1 touches every string, so its mass edit waits
until the other lanes are done. This page is therefore written by RC-4.

## 1. Accessible to everyone (RC-4)

The target is WCAG 2.2 level AA on the main screens: the chat list, a chat,
Status, and Settings.

### Contrast on bubbles

Measured as WCAG does (`lib/up/a11y/contrast.ts`), against the colours in
`styles/globals.css`.

| What | Before | Now |
|---|---|---|
| Sender name in a group (12 px, on the other person's bubble) | `hsl(H 55% 44%)` for every hue: under 4.5:1 for 179 of 360 hues in light, 206 in dark | lightness chosen per hue and per theme, the first that reaches 4.6:1 on that theme's bubble; the hue is unchanged |
| Time and ticks on an own bubble (11 px) | `--muted-foreground`: 4.0:1 light, 3.7:1 dark | `--up-bubble-own-meta`: 5.2:1 and 6.0:1 |
| "Not sent" on an own bubble | `--destructive`: 3.97:1 light, 2.58:1 dark | `--up-bubble-own-danger`: 5.4:1 and 4.6:1 |
| Secondary text on tinted surfaces (thread background, a selected row), light theme | `--muted-foreground` at 46%: 4.2 to 4.3:1 | 42%: 4.9:1 or better on every surface |

A sender's two colours are passed as custom properties on the element and
picked by theme in CSS, so there is no flash on a theme change and nothing
depends on JavaScript knowing the theme.

### What a screen reader is told

Two polite live regions (`components/up/a11y/announcer.tsx`), present from
the start and not drawn:

- **New messages**: "Asha Rao: Are you there?" when someone else's message
  arrives in the open chat, wherever the thread is scrolled to. Own messages
  are not read back. The words leave the page when the message is deleted or
  changed, and after ten seconds in any case, so a deleted message does not
  linger where it cannot be seen.
- **Typing**: "Asha Rao is typing…", once when it starts.

### The message list by keyboard

The thread is a focusable region (it scrolls with Page Up and Page Down).
With focus in it, Up and Down move from message to message, Home and End go
to the first and last loaded; a focused message opens its menu with Enter,
the menu key or Shift+F10. The per-message menu button stays in the Tab
order as before.

### Full-screen layers

The image viewer, the album viewer, the profile-photo viewer, the Status
viewer and the Status composer were hand-built `div`s with `role="dialog"`.
They are now one component (`components/up/a11y/overlay.tsx`) on the Radix
Dialog the rest of the app uses: focus moves in, Tab stays in, Escape
closes, focus returns to what opened the layer (noted before a field inside
can take it with `autoFocus`), and the page behind is hidden from assistive
technology. Each has a Close button.

### An avatar is a picture

Initials in an avatar are drawn with a CSS pseudo-element from a data
attribute, not written into the page. The avatar was already hidden from
assistive technology; as page text the initials made a control's name
("Settings") differ from the text inside it (WCAG 2.5.3).

### The automated check

`tests/web-console-next/e2e/accessibility.spec.ts` runs axe with the WCAG
2.0, 2.1 and 2.2 A and AA rule sets on a chat with messages both ways, on
Status and on Settings, in the light and the dark theme, and expects no
violation. It runs in CI's five browser jobs like every other spec.
`tests/web-console-next/src/up/reach-contrast.test.ts` measures the bubble
colours from `globals.css` directly, all 360 hues.

What axe cannot judge (whether an announcement is helpful, whether the
order of focus makes sense) is covered by the same spec's first test, by
behaviour: what the live regions say, where focus is after each key.

## 2. Text size and chat background (RC-5)

- **Text size** follows the system's setting by default: the app's type
  scale is in `rem`, and the root size is left to the browser. Settings →
  Appearance offers Default, Small, Large and Larger, stored on the device
  as a scale on the root font size (0.9, 1, 1.15, 1.3). Every font
  size and line height written in pixels is turned into rem when the
  stylesheet is built (`postcss-font-rem.cjs`), so all text scales together
  and no component changes. Spacing and controls are in rem already and grow
  with it; at Small they are a tenth smaller (a 44 px target becomes 40 px).
- **Chat background**: a small set of plain backgrounds per theme (the
  default pattern, none, and a few tints), chosen in the same place and
  stored on the device. A custom photo is out of scope: it would have to be
  checked for contrast with bubbles and text.

## 3. A catalogue for every string (RC-1)

`apps/web-console-next/src/lib/i18n/`:

- **Catalogues** are plain JSON, one file per language
  (`catalogues/en.json`, …), bundled with the app. Nothing is fetched at run
  time. Keys are dotted and named for where the sentence is shown
  (`chat.composer.placeholder`). Every sentence is whole: no sentence is
  built from pieces. A sentence that names something has a named
  placeholder (`"Remove {name} from the group?"`).
- **Plurals and selection** use ICU-style branches resolved with
  `Intl.PluralRules` (`{count, plural, one {# member} other {# members}}`);
  dates, times, numbers and relative times go through `Intl` with the
  chosen language.
- **`t(key, values?)`** returns the sentence; a React hook gives the `t` of
  the current language and re-renders on change. Outside React (the
  messenger's notices, the service worker) the same `t` is importable.
- **The language** follows the device (`navigator.languages`, first
  supported) and can be set per device in Settings; the choice is stored on
  the device only. `<html lang>` and `dir` follow it.
- **The lanes' string modules plug in as they are.** `FLOW_STRINGS`,
  the groups and calls modules already keep whole sentences, with functions
  for the ones that take a name. The shape asked of them: an object whose
  values are either a string or a function of named values returning a
  string. Such a module becomes a namespace of the catalogue
  (`flow.deleteTitle`) with no change at its call sites: the module's export
  is replaced by a proxy that looks each key up in the current language and
  falls back to the English the module carries.
- **Notices in a thread** ("Asha added Ben") are stored as data (who, what,
  whom) and rendered at view time in the reader's language with the
  person's current name. The actions and groups lanes already store theirs
  this way.
- **The guard**: a test that fails on a new hard-coded user-facing string
  in the directories already converted, and lists the directories still to
  convert, so the list only shrinks.
- **Emails** (identity-worker and notifications-worker templates) take the
  language of the request that caused them (`Accept-Language`), falling back
  to English; no language is stored for an account.

## 4. Hindi, Malayalam, Spanish and Arabic (RC-2)

Four more catalogues with the same keys. A test fails on a key missing from
any of them, or a placeholder that differs from English. The translations
are machine-drafted and recorded as such in the status file until a native
speaker has reviewed each. The legal pages stay in English.

## 5. Right-to-left (RC-3)

In Arabic `dir="rtl"` is set on the root. Layout uses logical properties
(`ms-`/`me-`, `ps-`/`pe-`, `start`/`end`) instead of left and right, so it
mirrors without a second stylesheet; icons that point (back, send, reply)
flip, those that do not (a clock, a tick) stay. A message's own direction
follows its text (`dir="auto"` on the bubble's text), whatever the app's
language: an English message in an Arabic app still reads left to right.
Swipe directions follow the layout.

## What an older client does

Nothing here is on the wire. A device on an older build keeps showing
English at the old sizes; a notice stored as data by a newer build is
already understood by builds that store them that way (the actions and
groups lanes' rule), and falls back to its stored English otherwise.
