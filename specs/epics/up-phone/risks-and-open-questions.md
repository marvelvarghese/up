# up-phone: risks and open questions

## Risks

| # | Risk | Mitigation |
|---|---|---|
| PH-A | Nobody can sign in on prod if phone-only is on before texts are delivered | The switch is separate from every deploy and the runbook says to turn it on only after a real code arrives on that environment |
| PH-B | SMS pumping fraud (bots requesting codes to premium numbers) | Per-number and per-IP limits; Twilio's geo permissions limited to the countries the owner allows; the cost alarm in the runbook |
| PH-C | SIM swap takes over an account | Same exposure as every SMS sign-in; the security events log records each new sign-in, and existing devices see a new linked device |
| PH-D | A number is recycled by the carrier to someone else | The new holder can sign in to the old account. v1 accepts this (as WhatsApp's re-registration does); a PIN is a later epic |
| PH-E | Email-only users who never add a number lose access when the switch flips | The add-your-number step runs for every session from PH-4 on, long before the switch, and the runbook says to check how many accounts have no number first |

## Open questions and the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Phone required, optional, or only? | **Phone only** (the owner's answer, 2026-12-16), behind the switch |
| Q2 | Which SMS provider? | Twilio Programmable Messaging behind an adapter |
| Q3 | Should Up text invitations? | No in v1: it costs money per text and invites spam; the inviter shares the link |
| Q4 | Which countries? | All, limited by the provider's geo permissions the owner sets |
