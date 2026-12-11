#!/usr/bin/env node
// Delivery health from the messaging worker's metric lines (up-hardening HD-4).
//
//   pnpm --filter @saas/messaging-worker exec wrangler tail up-messaging-worker-prod --format json \
//     | node tooling/ops/messaging-health.mjs --every 60
//
// Reads `wrangler tail --format json` events (or bare JSON log lines, one per
// line) on stdin, keeps only `msg: "metric"` lines, and prints one summary per
// window: send success rate, delivery latency, socket errors and refusals,
// mailbox backlog and key exhaustion. The lines carry no ids and no content
// (apps/messaging-worker/src/metrics.ts), so neither does this.
//
// `--every <seconds>` sets the window (default 60); `--once` reads to the end
// of stdin and prints a single summary (for a saved log file).

import { createInterface } from "node:readline";

/** Metric lines inside one tail event, or the line itself if it is one. */
export function metricsIn(raw) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const out = [];
  const take = (line) => {
    if (line && typeof line === "object" && line.msg === "metric" && typeof line.metric === "string") out.push(line);
  };
  if (Array.isArray(value?.logs)) {
    for (const log of value.logs) {
      for (const part of Array.isArray(log?.message) ? log.message : [log?.message]) {
        if (typeof part === "string") {
          try {
            take(JSON.parse(part));
          } catch {
            // not JSON
          }
        } else take(part);
      }
    }
  } else take(value);
  return out;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

/** Aggregate metric lines into the numbers the runbook talks about. */
export function summarize(lines) {
  const sends = lines.filter((l) => l.metric === "send");
  const outcomes = {};
  for (const s of sends) outcomes[s.outcome ?? "other"] = (outcomes[s.outcome ?? "other"] ?? 0) + 1;
  const ok = outcomes.ok ?? 0;
  const deliveries = lines.filter((l) => l.metric === "delivery");
  const acked = deliveries.reduce((a, d) => a + (d.acked ?? 0), 0);
  const latencySum = deliveries.reduce((a, d) => a + (d.latency_ms_sum ?? 0), 0);
  const batchMax = deliveries.map((d) => d.latency_ms_max ?? 0).sort((a, b) => a - b);
  const sockets = lines.filter((l) => l.metric === "socket");
  const count = (event) => sockets.filter((s) => s.event === event).length;
  const refusedBy = {};
  for (const s of sockets.filter((s) => s.event === "refused")) refusedBy[s.reason ?? "other"] = (refusedBy[s.reason ?? "other"] ?? 0) + 1;
  const abnormal = sockets.filter((s) => s.event === "close" && (s.reason === "abnormal" || s.reason === "server_error")).length;
  const backlogs = lines.filter((l) => l.metric === "backlog");
  return {
    sends: sends.length,
    send_success_rate: sends.length === 0 ? null : ok / sends.length,
    send_outcomes: outcomes,
    envelopes_live: sends.reduce((a, s) => a + (s.live ?? 0), 0),
    envelopes_sent: sends.reduce((a, s) => a + (s.envelopes ?? 0), 0),
    acked,
    delivery_latency_ms_mean: acked === 0 ? null : Math.round(latencySum / acked),
    delivery_latency_ms_p95_of_batch_max: percentile(batchMax, 95),
    sockets_opened: count("open"),
    socket_errors: count("error") + abnormal,
    socket_refused: refusedBy,
    backlog_pending_max: backlogs.reduce((a, b) => Math.max(a, b.pending ?? 0), 0),
    backlog_oldest_seconds_max: backlogs.reduce((a, b) => Math.max(a, b.oldest_seconds ?? 0), 0),
    prekeys_exhausted_devices: lines.filter((l) => l.metric === "prekeys_exhausted").reduce((a, l) => a + (l.devices ?? 0), 0),
  };
}

function format(summary, label) {
  const rate = summary.send_success_rate === null ? "—" : `${(summary.send_success_rate * 100).toFixed(1)}%`;
  return [
    `── ${label}`,
    `sends ${summary.sends}  success ${rate}  outcomes ${JSON.stringify(summary.send_outcomes)}`,
    `envelopes ${summary.envelopes_sent} (live ${summary.envelopes_live})  acked ${summary.acked}  latency mean ${summary.delivery_latency_ms_mean ?? "—"} ms, p95 batch max ${summary.delivery_latency_ms_p95_of_batch_max ?? "—"} ms`,
    `sockets opened ${summary.sockets_opened}  errors ${summary.socket_errors}  refused ${JSON.stringify(summary.socket_refused)}`,
    `backlog max ${summary.backlog_pending_max} (oldest ${Math.round(summary.backlog_oldest_seconds_max)} s)  prekeys exhausted ${summary.prekeys_exhausted_devices}`,
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const once = args.includes("--once");
  const everyIndex = args.indexOf("--every");
  const every = everyIndex >= 0 ? Number(args[everyIndex + 1]) : 60;
  let window = [];
  const flush = (label) => {
    console.log(format(summarize(window), label));
    window = [];
  };
  const timer = once ? null : setInterval(() => flush(new Date().toISOString()), every * 1000);
  for await (const raw of createInterface({ input: process.stdin })) window.push(...metricsIn(raw));
  if (timer) clearInterval(timer);
  flush(once ? "all input" : `${new Date().toISOString()} (end of input)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
