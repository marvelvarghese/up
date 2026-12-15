# messaging-worker — observability

What an operator can see about delivery health, per environment, without
seeing message content or who is talking to whom (up-hardening HD-4).

## What is logged

Workers Logs is on for `up-messaging-worker-stage` and `-prod`
(`observability` in `wrangler.template.jsonc`, unsampled). Besides the
sampled `timing` lines, the Worker and every Mailbox write one JSON line per
event with `"msg": "metric"`:

| `metric` | When | Labels | Numbers |
|---|---|---|---|
| `send` | every send request | `outcome` (`ok`, `delivery_incomplete`, or the refusal: `bad_request`, `forbidden`, `not_found`, `conflict`, `stale_devices`, `rate_limited`, `too_large`, `unavailable`, `error`), `kind` (`message`, `ephemeral`), `road` (`server`: sent by its own device; `bridge`: carried by the offline mesh and handed over by another phone, up-mesh MS-10) | `envelopes`, `live` (pushed to an open socket), `ms` (fan-out to the Mailboxes) |
| `delivery` | a device acknowledges envelopes | — | `acked`, `latency_ms_max`, `latency_ms_sum` (send → acknowledgement) |
| `socket` | a device socket opens, is refused, closes, or errors | `event` (`open`, `refused`, `close`, `error`), `reason` (`invalid_ticket`, `revoked`, `upgrade_required`, `replaced`, `normal`, `going_away`, `abnormal`, `server_error`, `other`) | `code` (close code), `seconds` (connection length) |
| `backlog` | a device connects | — | `pending` envelopes, `oldest_seconds` |
| `prekeys_exhausted` | a bundle fetch hands out a device with no one-time prekey | — | `devices` |

`src/metrics.ts` is the only way to write one. It keeps a label only if its
value is on that metric's list (anything else becomes `other`), keeps finite
numbers, and drops every other field, so no user, device, workspace,
conversation or envelope id and no ciphertext can reach the log. The whole
message exchange in `tests/messaging-worker/src/no-plaintext.test.ts` checks
every log line for message bytes and every metric line for ids.

**Not counted here**: sends the edge refused before they reached this Worker
(401 without a session, 429 at the edge's rate limiter). The edge's
`rate limit exceeded` warnings cover the second.

## Queries

### Live, from a terminal (any environment)

```bash
pnpm --filter @saas/messaging-worker exec wrangler tail up-messaging-worker-prod --format json | node tooling/ops/messaging-health.mjs --every 60
```

Prints a summary every 60 seconds: send success rate and outcomes, envelopes
sent and pushed live, acknowledgements and their latency (mean, and the 95th
percentile of each batch's maximum), sockets opened, socket errors (`error`
events plus `abnormal` and `server_error` closes), refusals by reason, the
largest backlog seen and key exhaustion. Use `-stage` for stage. `--once`
summarizes a saved file instead:

```bash
node tooling/ops/messaging-health.mjs --once < saved-tail.jsonl
```

`wrangler tail` needs the account's Cloudflare credentials; run it where you
already have them (it does not print them).

### Over time, in the Cloudflare dashboard

Workers & Pages → `up-messaging-worker-<env>` → Observability → Query
Builder, over the time range you need:

| Number | Filter | Calculation | Group by |
|---|---|---|---|
| Send success rate | `msg = metric` and `metric = send` | Count | `outcome` (rate = `ok` ÷ total) |
| Sends that reached devices live | `metric = send`, `outcome = ok` | Sum of `live` ÷ sum of `envelopes` | — |
| Envelopes bridged from the mesh | `metric = send`, `road = bridge` | Sum of `envelopes` | `outcome` |
| Delivery latency | `metric = delivery` | Sum of `latency_ms_sum` ÷ sum of `acked` (mean); P95 of `latency_ms_max` | — |
| Socket errors | `metric = socket` and (`event = error` or `reason = abnormal` or `reason = server_error`) | Count | `event`, `reason` |
| Socket refusals | `metric = socket`, `event = refused` | Count | `reason` |
| Mailbox backlog | `metric = backlog` | Max and P95 of `pending`; Max of `oldest_seconds` | — |
| Key exhaustion | `metric = prekeys_exhausted` | Sum of `devices` | — |

Save each as a query on that Worker so the next person starts from it.

### What normal looks like

- Send success at or near 100%. `stale_devices` and `conflict` refusals are
  part of normal operation (the client re-fetches and retries) and are
  excluded when judging health. `delivery_incomplete`, `unavailable` and
  `error` are not.
- Delivery latency: seconds for members with the app open; hours for members
  whose devices are off. Watch the mean move, not its value.
- Socket closes are mostly `going_away` (tab closed) and `replaced` (a newer
  connection from the same device). `abnormal` in bursts means the network
  or the runtime dropped connections.
- `invalid_ticket` refusals are a client on a slow network presenting a ticket
  past its 30 seconds; a steady stream from nowhere is someone guessing.

The runbook says what to do when these move.
