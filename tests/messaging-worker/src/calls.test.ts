import type { CallRelayCredentialsResponse } from "@saas/contracts/messaging";
import { CALL_LIMITS } from "@saas/contracts/messaging";
import { PUBLIC_STUN, RELAY_REQUEST_TIMEOUT_MS, readIceServers } from "../../../apps/messaging-worker/src/handlers/calls.js";
import { ALICE, CAROL, ORG_A_PUBLIC, createHarness, json, type Harness } from "./helpers";

// up-calls CL-1: the one thing the server adds for calls. With a TURN key set
// it hands out short-lived relay credentials; without one it answers "no
// relay". It stores nothing, logs nothing, and the key never leaves it.

interface Envelope<T> {
  data: T;
}

const path = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/calls/relay-credentials`;

/** What Cloudflare's `generate-ice-servers` answers (the shape in its documentation, made-up values). */
const RELAY_ANSWER = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turn:turn.cloudflare.com:443?transport=udp",
        "turn:turn.cloudflare.com:80?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "test-username.not-a-real-one",
      credential: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
  ],
};

interface Seen {
  url: string;
  authorization: string | null;
  body: unknown;
}

function relay(seen: Seen[], answer: () => Response): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), authorization: headers.get("authorization"), body: JSON.parse(String(init?.body ?? "null")) });
    return answer();
  }) as typeof fetch;
}

describe("up-calls CL-1: relay credentials", () => {
  let h: Harness;
  let logged: string[];
  let restore: () => void;

  beforeEach(() => {
    h = createHarness();
    logged = [];
    // Everything the Worker writes to its log, at any level, for the "never in a log line" checks.
    const sink = console as unknown as Record<string, (...args: unknown[]) => void>;
    const levels = ["log", "info", "warn", "error"];
    const originals = levels.map((level) => sink[level]!);
    for (const level of levels) {
      sink[level] = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      };
    }
    restore = () => levels.forEach((level, i) => (sink[level] = originals[i]!));
  });

  afterEach(() => {
    restore();
    h.close();
  });

  it("answers \"no relay\" when no TURN key is set, with only a place to learn one's address", async () => {
    const seen: Seen[] = [];
    h.env.TURN_FETCH = relay(seen, () => Response.json(RELAY_ANSWER, { status: 201 }));
    const before = Date.now();
    const res = await h.call("POST", path(), ALICE);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { data } = await json<Envelope<CallRelayCredentialsResponse>>(res);
    expect(data.relay).toBe("not_configured");
    expect(data.iceServers).toEqual([PUBLIC_STUN]);
    expect(data.iceServers.some((server) => server.username || server.credential)).toBe(false);
    expect(data.expiresAt).toBeNull();
    expect(Date.parse(data.serverTime)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(data.serverTime)).toBeLessThanOrEqual(Date.now());
    // The relay was not asked for anything.
    expect(seen).toHaveLength(0);
  });

  it("half a key is no key", async () => {
    const seen: Seen[] = [];
    h.env.TURN_FETCH = relay(seen, () => Response.json(RELAY_ANSWER, { status: 201 }));
    h.env.TURN_KEY_ID = "key-id-only";
    expect((await json<Envelope<CallRelayCredentialsResponse>>(await h.call("POST", path(), ALICE))).data.relay).toBe("not_configured");
    delete h.env.TURN_KEY_ID;
    h.env.TURN_KEY_API_TOKEN = "secret-only";
    expect((await json<Envelope<CallRelayCredentialsResponse>>(await h.call("POST", path(), ALICE))).data.relay).toBe("not_configured");
    expect(seen).toHaveLength(0);
  });

  it("hands out short-lived credentials when the TURN key is set, and never the key", async () => {
    const seen: Seen[] = [];
    h.env.TURN_KEY_ID = "test-turn-key-id";
    h.env.TURN_KEY_API_TOKEN = "test-turn-key-secret";
    h.env.TURN_FETCH = relay(seen, () => Response.json(RELAY_ANSWER, { status: 201 }));

    const before = Date.now();
    const res = await h.call("POST", path(), ALICE);
    expect(res.status).toBe(200);
    const text = await res.text();
    const { data } = JSON.parse(text) as Envelope<CallRelayCredentialsResponse>;
    expect(data.relay).toBe("ok");
    expect(data.iceServers).toEqual(RELAY_ANSWER.iceServers);
    const ttl = Date.parse(data.expiresAt!) - Date.parse(data.serverTime);
    expect(ttl).toBe(CALL_LIMITS.relayCredentialTtlSeconds * 1000);
    expect(Date.parse(data.serverTime)).toBeGreaterThanOrEqual(before);

    // Asked the way Cloudflare's documentation says, for exactly that lifetime, naming nobody.
    expect(seen).toEqual([
      {
        url: "https://rtc.live.cloudflare.com/v1/turn/keys/test-turn-key-id/credentials/generate-ice-servers",
        authorization: "Bearer test-turn-key-secret",
        body: { ttl: CALL_LIMITS.relayCredentialTtlSeconds },
      },
    ]);
    // The key's secret is in no answer and no log line; nor is the credential in a log.
    expect(text).not.toContain("test-turn-key-secret");
    expect(logged.join("\n")).not.toContain("test-turn-key-secret");
    expect(logged.join("\n")).not.toContain(RELAY_ANSWER.iceServers[1]!.credential!);
  });

  it("each request gets its own credential: nothing is cached or stored", async () => {
    const seen: Seen[] = [];
    h.env.TURN_KEY_ID = "test-turn-key-id";
    h.env.TURN_KEY_API_TOKEN = "test-turn-key-secret";
    let n = 0;
    h.env.TURN_FETCH = relay(seen, () =>
      Response.json({ iceServers: [{ urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: `u${++n}`, credential: `c${n}` }] }, { status: 201 }),
    );
    const tables = () => h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().length;
    const rows = () =>
      (h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
        .map(({ name }) => (h.database.db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n)
        .reduce((a, b) => a + b, 0);
    const tablesBefore = tables();
    const rowsBefore = rows();
    const first = await json<Envelope<CallRelayCredentialsResponse>>(await h.call("POST", path(), ALICE));
    const second = await json<Envelope<CallRelayCredentialsResponse>>(await h.call("POST", path(), ALICE));
    expect(first.data.iceServers[0]!.username).toBe("u1");
    expect(second.data.iceServers[0]!.username).toBe("u2");
    expect(tables()).toBe(tablesBefore);
    expect(rows()).toBe(rowsBefore);
  });

  it.each([
    ["the relay refuses", () => new Response("nope", { status: 403 })],
    ["the relay answers nonsense", () => new Response("<html>", { status: 201 })],
    ["the relay answers no credential", () => Response.json({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] }, { status: 201 })],
    [
      "the relay cannot be reached",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("says the relay is unavailable, and still answers, when %s", async (_name, answer) => {
    h.env.TURN_KEY_ID = "test-turn-key-id";
    h.env.TURN_KEY_API_TOKEN = "test-turn-key-secret";
    h.env.TURN_FETCH = relay([], answer as () => Response);
    const res = await h.call("POST", path(), ALICE);
    expect(res.status).toBe(200);
    const { data } = await json<Envelope<CallRelayCredentialsResponse>>(res);
    expect(data.relay).toBe("unavailable");
    expect(data.iceServers).toEqual([PUBLIC_STUN]);
    expect(data.expiresAt).toBeNull();
  });

  it("gives the relay's API a few seconds: one that hangs ends as unavailable instead of holding the call's set-up", async () => {
    h.env.TURN_KEY_ID = "test-turn-key-id";
    h.env.TURN_KEY_API_TOKEN = "test-turn-key-secret";
    let signal: AbortSignal | null | undefined;
    h.env.TURN_FETCH = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal;
      // What fetch does when its time runs out.
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as typeof fetch;
    const res = await h.call("POST", path(), ALICE);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
    expect(RELAY_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(1_000);
    expect(RELAY_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    expect(res.status).toBe(200);
    const { data } = await json<Envelope<CallRelayCredentialsResponse>>(res);
    expect(data.relay).toBe("unavailable");
  });

  it("refuses a caller who is not signed in, and one who is not a member, before the relay is asked", async () => {
    const seen: Seen[] = [];
    h.env.TURN_KEY_ID = "test-turn-key-id";
    h.env.TURN_KEY_API_TOKEN = "test-turn-key-secret";
    h.env.TURN_FETCH = relay(seen, () => Response.json(RELAY_ANSWER, { status: 201 }));
    expect((await h.call("POST", path(), null)).status).toBe(401);
    const outsider = await h.call("POST", path(), CAROL);
    expect([403, 404]).toContain(outsider.status);
    expect(await outsider.text()).not.toContain("turn:");
    expect((await h.call("GET", path(), ALICE)).status).toBe(405);
    expect(seen).toHaveLength(0);
  });

  it("passes on only well-formed ICE servers", () => {
    expect(readIceServers(null)).toEqual([]);
    expect(readIceServers({ iceServers: "turn:x" })).toEqual([]);
    expect(
      readIceServers({
        iceServers: [
          { urls: "stun:stun.cloudflare.com:3478" },
          { urls: ["https://evil.example/x", "javascript:alert(1)"] },
          { urls: ["turn:turn.cloudflare.com:3478?transport=udp"] }, // a relay with no credential
          { urls: ["turn:turn.cloudflare.com:3478?transport=udp", 7, "turn:bad host"], username: "u", credential: "c", extra: "dropped" },
          { urls: ["turns:turn.cloudflare.com:443?transport=tcp"], username: "u".repeat(CALL_LIMITS.maxIceCredentialLength + 1), credential: "c" },
        ],
      }),
    ).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "u", credential: "c" },
    ]);
  });
});
