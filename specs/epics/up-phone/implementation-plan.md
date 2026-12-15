# up-phone: implementation plan

Order: PH-2 before PH-3 (the page needs the routes), PH-4 after PH-3 (it uses
the page's number input), PH-5 last (it retires what the others replace).

## PH0: the spec (PH-1)

**Done when** this doc set and the task contracts are on `main`.

## PH1: sign in with a code by text (PH-2, PH-3)

PH-2, the routes: migration `290_identity_phone`, the `phone` auth identity,
`identity_phone_challenges`, the four routes and `GET /v1/auth/methods` on
identity, the edge forwarding them, the `sms` channel with the Twilio
adapter on notifications, the rate limits, test numbers on dev and stage, the
contracts and the SDK.

PH-3, the page: the two-step phone form (country picker, code boxes, WebOTP,
resend), the new-account name step, in the console and the native bundle.

**Done when**

- a test number signs in on stage through the new page, and a new number
  gets an account with the name it gave;
- a wrong code five times burns the challenge, and the sixth text in ten
  minutes is refused;
- with `TWILIO_*` set on stage, a real phone receives a code and signs in
  (owner, with the runbook).

## PH2: everyone has a number (PH-4)

Add-your-number after sign-in and in Settings; invitations by number
(migration `300_membership_invitations_by_phone`), the invite dialog's number
field, `/v1/invitations/mine` matching numbers.

**Done when** an email-only account adds a number and then signs in with it,
and an invitation to a number appears for the person who verifies that number.

## PH3: phone only (PH-5)

`SIGNIN_METHODS` on identity; the email and OAuth routes refuse new sign-ins
when it is `phone`; the page hides the email link; the add-your-number step
cannot be skipped. The switch's value per environment is set by the owner
after a real delivery.

**Done when** with the switch on (tested on dev and in the unit tests), the
page offers only a number and the retired routes answer `410`.
