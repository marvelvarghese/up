import { METRICS, closeReason, metricLine, sendOutcome } from "@messaging-worker/metrics";

// up-hardening HD-4: what a metric line may hold is fixed, whatever a caller
// passes. The whole-exchange check (no id, no bytes, in any log line) is in
// no-plaintext.test.ts.

describe("HD-4 metric lines", () => {
  it("keep known labels and finite numbers, round numbers, and drop everything else", () => {
    const line = metricLine("send", {
      outcome: "ok",
      kind: "message",
      envelopes: 3,
      live: 2,
      ms: 12.7,
      // what a careless caller might pass:
      ...({ userId: "usr_0123456789abcdef0123456789abcdef", ciphertext: "AAAA", envelopesList: ["x"] } as object),
    });
    expect(line).toEqual({ level: "info", msg: "metric", metric: "send", outcome: "ok", kind: "message", envelopes: 3, live: 2, ms: 13 });
  });

  it("turn a label value that is not on the list into 'other'", () => {
    const sneaky = "dev_0123456789abcdef0123456789abcdef" as unknown as "open";
    expect(metricLine("socket", { event: sneaky })).toEqual({ level: "info", msg: "metric", metric: "socket", event: "other" });
  });

  it("drop numbers that are not finite", () => {
    expect(metricLine("delivery", { acked: Number.NaN, latency_ms_max: Infinity, latency_ms_sum: 5 })).toEqual({
      level: "info",
      msg: "metric",
      metric: "delivery",
      latency_ms_sum: 5,
    });
  });

  it("name close codes and send outcomes from closed lists", () => {
    expect(closeReason(1000)).toBe("normal");
    expect(closeReason(1006)).toBe("abnormal");
    expect(closeReason(4321)).toBe("other");
    expect(sendOutcome(201, undefined)).toBe("ok");
    expect(sendOutcome(409, "stale_devices")).toBe("stale_devices");
    expect(sendOutcome(409, "usr_secret")).toBe("conflict");
    expect(sendOutcome(500, undefined)).toBe("error");
    for (const spec of Object.values(METRICS)) {
      for (const values of Object.values(spec.labels) as string[][]) {
        for (const v of values) expect(v).toMatch(/^[a-z_]+$/);
      }
    }
  });
});

// @ts-expect-error -- a plain .mjs operator script, no types
import { metricsIn, summarize } from "../../../tooling/ops/messaging-health.mjs";

describe("HD-4 tooling/ops/messaging-health.mjs", () => {
  const tail = (...lines: object[]) => JSON.stringify({ outcome: "ok", logs: lines.map((l) => ({ message: [JSON.stringify(l)] })) });

  it("reads metric lines out of wrangler tail events and bare lines, and ignores the rest", () => {
    expect(metricsIn(tail(metricLine("send", { outcome: "ok" }), { msg: "timing" }))).toHaveLength(1);
    expect(metricsIn(JSON.stringify(metricLine("socket", { event: "open" })))).toHaveLength(1);
    expect(metricsIn("not json")).toEqual([]);
  });

  it("computes send success rate, delivery latency, socket errors, backlog and key exhaustion", () => {
    const s = summarize([
      metricLine("send", { outcome: "ok", envelopes: 2, live: 1 }),
      metricLine("send", { outcome: "ok", envelopes: 1, live: 0 }),
      metricLine("send", { outcome: "rate_limited" }),
      metricLine("send", { outcome: "delivery_incomplete", envelopes: 2, live: 0 }),
      metricLine("delivery", { acked: 3, latency_ms_max: 900, latency_ms_sum: 1200 }),
      metricLine("delivery", { acked: 1, latency_ms_max: 100, latency_ms_sum: 100 }),
      metricLine("socket", { event: "open" }),
      metricLine("socket", { event: "error" }),
      metricLine("socket", { event: "close", reason: "abnormal", code: 1006 }),
      metricLine("socket", { event: "close", reason: "normal", code: 1000 }),
      metricLine("socket", { event: "refused", reason: "invalid_ticket" }),
      metricLine("backlog", { pending: 40, oldest_seconds: 3600 }),
      metricLine("prekeys_exhausted", { devices: 2 }),
    ]);
    expect(s.send_success_rate).toBe(0.5);
    expect(s.send_outcomes).toEqual({ ok: 2, rate_limited: 1, delivery_incomplete: 1 });
    expect(s.envelopes_sent).toBe(5);
    expect(s.acked).toBe(4);
    expect(s.delivery_latency_ms_mean).toBe(325);
    expect(s.socket_errors).toBe(2);
    expect(s.socket_refused).toEqual({ invalid_ticket: 1 });
    expect(s.backlog_pending_max).toBe(40);
    expect(s.prekeys_exhausted_devices).toBe(2);
  });

  it("says nothing it cannot know: no sends means no rate", () => {
    expect(summarize([]).send_success_rate).toBeNull();
  });
});
