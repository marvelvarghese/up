# identity-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth.

## Verify

The deploy lane's own verify/smoke is the gate. End-to-end behavior is
exercised through `api-edge` (this Worker has no public URL).

## Common failures

- **A profile photo upload answers 415**: the bytes are not the WebP or JPEG
  the `Content-Type` says (a PNG renamed `.webp` is the usual case). 413: it is
  over 64 KiB; the client resizes before uploading.
- **A member's photo answers 404 to a member who should see it**: check that
  both people are active members of the workspace in the URL (the directory
  hands out one URL per workspace); a 503 means membership-worker could not be
  asked.

- **Missing `WIRING_*` secret at deploy**: the infrastructure terraform
  upstream has not applied — check that lane first; within one
  convergence run the DAG guarantees order.
- **Service-binding target missing (Cloudflare 10143)**: the target
  Worker does not exist yet on this account — converge the fleet before
  this lane (the bootstrap's two-pass landing handles first boot).
- **Smoke fails right after a first deploy**: a brand-new workers.dev
  route can 4xx for a few seconds; the lane already retries — persistent
  failure means a real regression.

## Sign in with a mobile number (up-phone)

Codes are texted through Twilio Programmable Messaging. Set three runtime
secrets per environment (by name; never paste the values anywhere else):

```bash
orun secrets set TWILIO_ACCOUNT_SID --org ws_T1HM788Z --env stage
orun secrets set TWILIO_AUTH_TOKEN --org ws_T1HM788Z --env stage
orun secrets set TWILIO_MESSAGING_SERVICE_SID --org ws_T1HM788Z --env stage
```

In the Twilio console, limit the Messaging Service's geo permissions to the
countries Up serves (SMS pumping, risk PH-B) and set a spend alert.

Without the secrets, `dev` and `stage` hand every code back in the
response (as email codes are, `DEBUG_DELIVERY`), and `prod` answers
`503 sms_unavailable`. Test numbers `+1 NPA 555-0100` to `555-0199` are
never texted on any environment and are refused on prod.

**Check a real text:** sign in on the console with your own number; the
code should arrive within a few seconds, and the security events show
`phone.challenge.created` with `delivery: sms`.

### Phone only (PH-5)

`SIGNIN_METHODS` in `wrangler.template.jsonc` lists the sign-in methods per
environment: `phone,email,oauth` (default) or `phone`. With `phone`:

- `/v1/auth/login/start`, `/login/complete` and the OAuth start and
  callback routes answer `410 sign_in_method_retired`;
- the sign-in page shows only the number, and OAuth lists no providers;
- an account with no number must add one before it can go on.

Existing sessions keep working. Turn it on for an environment only after
a real text has arrived there, and after checking how many active accounts
still have no number (they will have to add one on their next visit):

```sql
SELECT COUNT(*) FROM identity_users u
WHERE u.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM identity_auth_identities a WHERE a.user_id = u.id AND a.provider = 'phone');
```

To turn it on, change that environment's `SIGNIN_METHODS` to `"phone"` in a
pull request; the merge deploys it. To turn it off, change it back.
