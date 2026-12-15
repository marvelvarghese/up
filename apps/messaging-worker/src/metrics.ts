/**
 * Delivery-health metrics (up-hardening HD-4).
 *
 * One JSON line per event on the Worker's log, with `msg: "metric"`, which
 * Workers Logs indexes and the queries in docs/observability.md aggregate.
 *
 * What a line may hold is fixed here and nowhere else: a metric name from
 * METRICS, labels whose values come from a closed list, and finite numbers.
 * No user, device, workspace, conversation or envelope id, no ciphertext,
 * no free text: an operator can see that sends fail or sockets drop without
 * seeing who or what. A value that is not on the list is replaced by
 * "other" and an unknown field is dropped, so a careless caller cannot
 * leak one.
 */

/** Each metric, with the labels it may carry and their allowed values. */
export const METRICS = {
  /** A send request (POST …/conversations/{id}/messages) and how it ended. */
  send: {
    labels: {
      outcome: ["ok", "delivery_incomplete", "bad_request", "forbidden", "not_found", "conflict", "stale_devices", "rate_limited", "too_large", "unavailable", "error"],
      kind: ["message", "ephemeral"],
      /** up-mesh MS-10: sent by its own device, or carried by the mesh and handed over by a bridge. */
      road: ["server", "bridge"],
    },
    numbers: ["envelopes", "live", "ms"],
  },
  /** Envelopes a device acknowledged, and how long they waited (receipt → ack). */
  delivery: {
    labels: {},
    numbers: ["acked", "latency_ms_max", "latency_ms_sum"],
  },
  /** A device socket's life: opened, refused, closed (with its close code), errored. */
  socket: {
    labels: {
      event: ["open", "refused", "close", "error"],
      reason: ["invalid_ticket", "revoked", "upgrade_required", "replaced", "normal", "going_away", "abnormal", "server_error", "other"],
    },
    numbers: ["code", "seconds"],
  },
  /** A device's backlog when it connects: envelopes waiting, and the oldest one's age. */
  backlog: {
    labels: {},
    numbers: ["pending", "oldest_seconds"],
  },
  /** A prekey-bundle fetch found a device with no one-time prekey left. */
  prekeys_exhausted: {
    labels: {},
    numbers: ["devices"],
  },
} as const;

export type MetricName = keyof typeof METRICS;

type Labels<M extends MetricName> = {
  [K in keyof (typeof METRICS)[M]["labels"]]?: (typeof METRICS)[M]["labels"][K] extends readonly (infer V)[] ? V : never;
};
type Numbers<M extends MetricName> = {
  [K in (typeof METRICS)[M]["numbers"][number]]?: number;
};

export type MetricFields<M extends MetricName> = Labels<M> & Numbers<M>;

/** The line that would be logged, after every field has been checked. */
export function metricLine<M extends MetricName>(name: M, fields: MetricFields<M>): Record<string, string | number> {
  const spec = METRICS[name] as { labels: Record<string, readonly string[]>; numbers: readonly string[] };
  const line: Record<string, string | number> = { level: "info", msg: "metric", metric: name };
  for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
    const allowed = spec.labels[key];
    if (allowed) {
      line[key] = typeof value === "string" && allowed.includes(value) ? value : "other";
    } else if (spec.numbers.includes(key) && typeof value === "number" && Number.isFinite(value)) {
      line[key] = Math.round(value);
    }
  }
  return line;
}

/** Log one metric. Never throws: observability must not break a request. */
export function emitMetric<M extends MetricName>(name: M, fields: MetricFields<M>): void {
  try {
    // eslint-disable-next-line no-console -- the metric line is the product here (HD-4)
    console.log(JSON.stringify(metricLine(name, fields)));
  } catch {
    // nothing to do
  }
}

/** A WebSocket close code as a label. */
export function closeReason(code: number): NonNullable<MetricFields<"socket">["reason"]> {
  if (code === 1000) return "normal";
  if (code === 1001) return "going_away";
  if (code === 1005 || code === 1006) return "abnormal";
  if (code === 1011) return "server_error";
  return "other";
}

/** An error code from a send as an outcome label. */
export function sendOutcome(status: number, code: string | undefined): NonNullable<MetricFields<"send">["outcome"]> {
  if (status < 300) return "ok";
  const known = METRICS.send.labels.outcome as readonly string[];
  if (code && known.includes(code)) return code as NonNullable<MetricFields<"send">["outcome"]>;
  if (status === 400 || status === 422) return "bad_request";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 413) return "too_large";
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  return "error";
}
