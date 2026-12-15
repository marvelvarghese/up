# up-phone: design

## 1. The model

Identity already has users, auth identities (`identity_auth_identities`,
`provider` + `subject`), short-lived login challenges and sessions. A phone
number is one more auth identity:

| Row | Value |
|---|---|
| `identity_auth_identities.provider` | `phone` |
| `identity_auth_identities.subject` | the number in E.164 (`+447700900123`), after parsing and normalising |
| `metadata` | `{"verifiedAt": "<iso>", "country": "GB"}` |

The unique index on `(provider, subject)` already guarantees one account per
number.

`identity_users.email` is `NOT NULL` and uniquely indexed. A user who signs
up with a number has no email, so the row stores a placeholder that can never
be delivered to: `<user public id>@phone.up.invalid` (`.invalid` is reserved by
RFC 2606). The profile API reports `email: null` for such a user, and nothing
sends mail to the `.invalid` domain (the notifications worker refuses it).
Rebuilding `identity_users` to drop `NOT NULL` would mean a D1 table rebuild
under every foreign key in identity; the placeholder is the smaller change.

SMS codes get their own table, because `identity_login_challenges.method` is
checked to `('email_code', 'magic_link')` and a challenge there must name a
user, while a text goes to a number that may not have an account yet:

```sql
CREATE TABLE identity_phone_challenges (
  id            TEXT PRIMARY KEY,
  phone_e164    TEXT NOT NULL,
  purpose       TEXT NOT NULL,          -- 'sign_in' | 'add_number'
  user_id       TEXT,                   -- set for 'add_number'
  code_hash     TEXT NOT NULL,          -- SHA-256(challenge id ‖ code)
  attempts      INTEGER NOT NULL DEFAULT 0,
  expires_at    TEXT NOT NULL,
  consumed_at   TEXT,
  ip_hash       TEXT,
  created_at    TEXT NOT NULL
);
```

## 2. The code

- Six digits from `crypto.getRandomValues`, uniform (rejection sampling).
- Stored only as `SHA-256(challenge id ‖ code)`; compared in constant time.
- Valid five minutes; five wrong tries burn the challenge.
- Limits, counted in D1 over a sliding window: three texts per number per
  ten minutes and ten per day; twenty starts per IP hash per hour. Over a
  limit the route answers `429` with `retryAfter`, and sends nothing.
- The text reads `Your Up code is 123456. Don't share it.` followed by the
  WebOTP line `@<console host> #123456`, so Android and iOS offer to fill it.

## 3. Sending the text

The notifications worker gains an `sms` channel with a provider adapter:

```ts
interface SmsProvider { send(to: string, body: string): Promise<{ id: string }> }
```

The first adapter is Twilio Programmable Messaging (`POST
/2010-04-01/Accounts/{sid}/Messages.json` with a Messaging Service SID), with
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID`
as runtime secrets. Identity calls the notifications worker over its service
binding and waits for the provider's accept, so the page can say "we couldn't
text that number" rather than wait for a code that never comes.

**Test numbers.** In `dev` and `stage` only, numbers in `+1 555 0100` to
`+1 555 0199` (reserved for fiction by the NANP) are never texted; they accept
the code in the `PHONE_TEST_CODE` secret. Prod refuses them. That is how CI,
the e2e tests and anyone without a phone sign in on stage.

## 4. The routes

All on identity, forwarded by the edge, none needing a session except
`add`:

| Route | Body | Answer |
|---|---|---|
| `POST /v1/auth/phone/start` | `{ phone, purpose: "sign_in" }` | `{ challengeId, expiresAt, resendAfter, maskedPhone }` |
| `POST /v1/auth/phone/verify` | `{ challengeId, code, displayName? }` | a session, as `/v1/auth/login/complete` gives today, plus `isNewUser` |
| `POST /v1/auth/phone/add/start` | `{ phone }` (session) | as `start`, purpose `add_number` |
| `POST /v1/auth/phone/add/verify` | `{ challengeId, code }` (session) | `{ phone }`; the number is now on this account |

`verify` for a number with no account creates the user then (display name
from the body, required for a new user, asked for on the page after the code).
A number already on another account cannot be added (`409`).

`GET /v1/auth/methods` answers `{ methods: ["phone"] }` or
`["phone","email","oauth"]`, from `SIGNIN_METHODS`, so the page knows what to
show.

## 5. The page

`/login` becomes a two-step phone form, in the console and the native app:

1. **Your number**: a country picker (flag, name, dialling code; guessed from
   `navigator.language`, searchable) and the national number, formatted as
   typed. Parsing and validation use `libphonenumber-js` (min metadata,
   ~80 KB). "Next" texts the code.
2. **The code**: six boxes with `autocomplete="one-time-code"` and
   `inputmode="numeric"`; paste fills all six; the WebOTP API fills them on
   Android Chrome; a "Resend" link counts down from `resendAfter`; "Wrong
   number?" goes back.
3. **Your name** (new accounts only): display name, then on into
   onboarding as today.

While `SIGNIN_METHODS` still includes email, a quiet "Sign in with email
instead" link under step 1 opens today's form.

## 6. Existing accounts (PH-4)

A signed-in user with no `phone` identity sees a full-screen "Add your mobile
number" step after sign-in (and a row in Settings → Account). It uses the
`add` routes. It can be skipped while email sign-in is still on, and cannot
be skipped once the environment is phone-only.

## 7. Invitations by number (PH-4)

`membership_organization_invitations` gains `phone_e164` (nullable) beside
`email_lower`, with an index on `(phone_e164, status)`. An invitation names a
number or an email. `GET /v1/invitations/mine` matches the caller's verified
numbers as well as their email. The invite dialog takes a number (same
country picker) and the invitation link still works as today. Up does not
text invitations in v1: the inviter shares the link (see Q3).

## 8. The switch (PH-5)

`SIGNIN_METHODS` is a plain variable on identity, `phone,email,oauth` by
default. With `phone`:

- `/v1/auth/login/start`, `/v1/auth/login/complete` and the OAuth start and
  callback routes answer `410 sign_in_method_retired`;
- existing sessions keep working; a session whose user has no number is sent
  to "Add your mobile number" and cannot skip it;
- the page shows only the phone form.

The owner turns it on with `orun` config per environment, after a real code
has arrived on that environment (runbook).

## 9. What other people see

A number is shown to another member only when both are in the same
workspace, on the contact card, as today's email is. There is no lookup by
number across workspaces and no contact upload.

## 10. Alternatives considered and rejected

- **Twilio Verify** (Twilio generates and checks the code). Less code of ours,
  but ties the challenge to one vendor and makes test numbers and the rate
  limits Twilio's. Our own code plus a send-only adapter lets the provider
  change (MessageBird, Vonage, AWS SNS) with one file.
- **A `phone` column on `identity_users`.** Simpler reads, but a user could
  then have one number only, and the uniqueness and verification state would
  duplicate what auth identities already model.
- **Rebuilding `identity_users` to make email nullable.** Correct, but a
  table rebuild under live foreign keys in D1, with no transactions; the
  `.invalid` placeholder carries no risk.
- **Turning phone-only on in the same deploy.** Would lock every user out
  of prod until the SMS secrets exist. The switch is separate on purpose.

## 11. Out of scope

Contact discovery, texting invitations, voice calls as a fallback for
codes, SIM-swap detection beyond the rate limits, and changing a number
(v1: add the new one, then remove the old one in Settings).
