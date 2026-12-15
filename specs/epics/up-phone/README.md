# Epic: up-phone (EP-6, prefix PH)

**Up signs people in with their mobile number. You type your number, Up
texts you a six-digit code, you type it back, and you are in: no email, no
password, no Google or GitHub. The number becomes who you are in Up, so a
workspace invites people by their number, and a person who signed in with
email before this epic adds a verified number once and from then on signs in
with it. The design idea that keeps it small is that a phone number is one
more auth identity on the user the identity service already has: sessions,
workspaces, devices and keys do not change.**

Phone-only is switched on per environment, and only after a real text has
been delivered there. Until the owner has set the SMS provider's secrets and
seen a code arrive on stage, email sign-in keeps working, so nobody is
locked out by a deploy.

## Status

| Field | Value |
|-------|-------|
| Status | Proposed 2026-12-16. The owner chose phone-only sign-in (Q1 below) |
| Cluster | **PH** (PH0–PH3) |
| Owner(s) | `apps/identity-worker` (phone identities, SMS codes, the sign-in switch) · `apps/membership-worker` (invitations by number) · `apps/notifications-worker` (the SMS channel) · `apps/web-console-next` (the sign-in page, add-your-number, invite by number) · `packages/contracts` + `packages/sdk` |
| Builds on | `cirrus-baseline` identity (users, auth identities, challenges, sessions), `up-messenger` (invitations, the messenger shell), `up-mesh` (the native app, which uses the same sign-in) |
| Changes | One migration (phone identities and SMS challenges), four identity routes, an SMS provider behind the notifications worker, a new sign-in page, invitations addressed to a number. New secrets per environment: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID`. A new variable: `SIGNIN_METHODS` |
| Decisions locked (proposed) | (1) A number is an auth identity (`provider = 'phone'`, subject = E.164), not a column on the user. (2) Codes are ours: six digits, hashed, five minutes, five tries, sent through a provider adapter (Twilio first). (3) Phone-only is a per-environment switch (`SIGNIN_METHODS=phone`), turned on after a real delivery, never by a deploy alone. (4) Existing email users keep their account: they add a number once, then sign in with it. (5) Numbers are never shown to other members unless they are already in a workspace together |
| Gate | PH1 is the gate: a code texted to a real phone on stage signs a person in. Without the provider's secrets, PH1 ships with test numbers only and PH3's switch stays off |
| Shipped as | |

## Read order

1. `design.md`: the model, the routes, the page, the switch, the alternatives rejected
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong, and the default taken for each open question
4. `IMPLEMENTATION-STATUS.md`: what actually shipped

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| PH0: the spec | this doc set (PH-1) | merged |
| PH1: sign in with a code by text | phone identities, SMS codes, the provider adapter, test numbers (PH-2); the new sign-in page in the console and the app (PH-3) | on stage, a test number signs in from the new page; with the provider's secrets set, a real phone does too |
| PH2: everyone has a number | add-your-number for existing accounts, invitations by number (PH-4) | an email-only account is asked for its number once and then signs in with it; an invitation to a number appears for whoever verifies that number |
| PH3: phone only | the `SIGNIN_METHODS` switch, email and OAuth sign-in retired for new sign-ins (PH-5) | with the switch on, the sign-in page offers only a number, and the email and OAuth routes refuse new sign-ins |
