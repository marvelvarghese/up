# up-phone (PH): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PH0: the spec | Merged | #46 |
| PH1: sign in with a code by text | Built: the routes (PH-2) and the page (PH-3). A real text on stage waits for the owner's Twilio secrets; test numbers sign in today | #49, #50 |
| PH2: everyone has a number | Not started | |
| PH3: phone only | Not started | |

## PH-2: the routes

- Migration `290_identity_phone`: `identity_phone_challenges` (the code's
  hash, tries, expiry, the caller's IP hash) and an index on auth identities by
  user and provider. A number is an auth identity, `provider = 'phone'`.
- `POST /v1/auth/phone/start`, `/verify`, `/add/start`, `/add/verify` and
  `GET /v1/auth/methods` on identity, forwarded by the edge, which now also
  forwards `cf-connecting-ip` so identity can count codes per address.
- Codes: six digits by rejection sampling, `SHA-256(challenge id ‖ code)`,
  five minutes, five tries. Limits: one text per 30 s per number, three per
  ten minutes, ten a day, twenty starts an hour per IP.
- A new number needs a display name; the page sends the same code again with
  it (`422 display_name_required` leaves the code valid).
- Tests: `tests/identity-worker/src/phone.test.ts` runs the handlers against
  SQLite with every migration applied (17 tests).

### Departures from `design.md`

- **SMS is sent by identity, not the notifications worker** (design §3). The
  page needs the provider's yes or no before it shows the code screen, and the
  notifications worker queues; the adapter (`apps/identity-worker/src/phone/sms.ts`)
  is the same one-file seam. The Twilio secrets are identity's.
- **No `PHONE_TEST_CODE` secret** (design §3). Test numbers (`+1 NPA 555 01xx`)
  are never texted and their code comes back in the response, as email codes
  already do where `DEBUG_DELIVERY` is on; prod refuses them. Without the
  Twilio secrets, dev and stage hand every code back the same way, and prod
  answers `503 sms_unavailable`.
- **The placeholder email is reported as it is** (design §1 said `null`). The
  member directory, membership and the actor headers all carry a string email;
  `isPhonePlaceholderEmail()` in `@saas/contracts/auth` lets the console hide
  it.

## PH-3: the page

- `/login` (console and the native bundle): Welcome → **Enter your phone
  number** (country picker with flags, names from `Intl.DisplayNames`, the
  calling code beside the field) → **Verify your number** (the same six code
  boxes, one-time-code autofill and paste, resend after 30 s, "Wrong
  number?") → **Profile info** for a new number, which sends the code again
  with the name and makes the account.
- "Sign in with email instead" stays under the number while
  `GET /v1/auth/methods` includes `email`; OAuth buttons show only while it
  includes `oauth`.
- Tests: `tests/web-console-next/src/phone-sign-in.test.ts` (parsing, the
  countries, the messages) and two new e2e tests in `e2e/login.spec.ts` (a new
  number, a known number with phone only). The email e2e tests now reach the
  email form through the link.

### Departures from `design.md`

- **No `libphonenumber-js`** (design §5). The picker and parser are ~150 lines
  (`apps/web-console-next/src/lib/auth/phone.ts`): calling codes for every
  country, names from the browser, a trunk-0 rule and the E.164 shape. They
  don't know each country's number lengths; the server and the provider
  refuse a number that doesn't exist. It keeps 80 KB out of the bundle and
  the lockfile unchanged.
- **The country picker is the platform's `<select>`**, so it searches by
  typing on desktop and opens the native wheel on phones.
