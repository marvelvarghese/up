# up-phone (PH): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PH0: the spec | Merged | #46 |
| PH1: sign in with a code by text | Built: the routes (PH-2) and the page (PH-3). A real text on stage waits for the owner's Twilio secrets; test numbers sign in today | #49, #50 |
| PH2: everyone has a number | Built (PH-4) | #51 |
| PH3: phone only | Built (PH-5): the switch is in place and off everywhere (`SIGNIN_METHODS=phone,email,oauth`). Turning it on per environment is the owner's step after a real text arrives (runbook) | #53 |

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

## PH-4: everyone has a number; invitations by number

- `GET /v1/auth/profile` now lists the account's verified numbers
  (`user.phones`). The messenger asks an account with none for one after
  sign-in ("Add your mobile number", the same steps as sign-in against
  `/v1/auth/phone/add/*`); while email sign-in is on, "Not now" waits until
  the next session. Settings → Account → Phone number lists them and adds
  another.
- An invitation names an email or a number (`{ phone, role }`). Invitations
  to a number are not emailed or texted: the inviter gets the link to share
  (`delivery.mode = "share"`), and the person finds the invitation in Up when
  they sign in with that number. Accepting by id and by link, and declining,
  match the caller's email and each of their numbers.
- A phone-only account is never emailed (the invitation-accepted email
  skips it), its placeholder email is hidden in the console, it confirms
  account deletion by typing DELETE, and email sign-in refuses the
  placeholder (on stage, where email codes come back in the response, that
  would otherwise have been a way into a phone account).
- Tests: `tests/membership-worker/src/phone-invitations.test.ts` (7, through
  the real edge, identity and membership on SQLite); e2e: invite by number
  and the add-your-number screen (`e2e/messenger.spec.ts`).

### Departures from `design.md`

- **No migration for invitations by number** (design §7 had a
  `phone_e164` column). An invitation to a number is filed under the address
  `+447700900123@phone.up.invalid`, so every existing query, index and the
  single-use, expiry and seat rules apply unchanged; `phoneOfInvitationAddress()`
  reads the number back for display.
- **Membership asks identity for the caller's numbers** (the internal batch
  route with `includePhones`, one person at a time) rather than the edge
  forwarding them on every request.

## PH-5: the phone-only switch

- `SIGNIN_METHODS` is a plain variable per environment in
  `apps/identity-worker/wrangler.template.jsonc`, `phone,email,oauth` on dev,
  stage and prod. With `phone`, `/v1/auth/login/start`, `/login/complete` and
  the OAuth start and callback routes answer `410 sign_in_method_retired`,
  `GET /v1/auth/oauth/providers` lists none, the page shows only the number,
  and the add-your-number screen has no "Not now".
- The runbook (`apps/identity-worker/docs/runbook.md`) says how to set the
  Twilio secrets, check a real text, count the accounts with no number, and
  flip the switch in a pull request.
- Tests: `tests/identity-worker/src/phone-only.test.ts` (3) and an e2e for
  the gate with no way to skip.
