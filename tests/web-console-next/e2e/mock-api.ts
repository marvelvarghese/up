// The API the messenger talks to, played by the test.
//
// Every request to an api-edge host is answered here, in the server's own
// envelopes ({ data, meta } and { error }). It keeps just enough state to
// behave like the real routes the first-run flow uses: one identity key per
// member (409 identity_key_mismatch, replaceIdentity), revocation, and prekey
// counts. Requests are recorded so a test can assert what the page sent.
import type { BrowserContext, Route } from "@playwright/test";

export const ORG_ID = "org_0000000000000000000000000000a001";
export const SELF_ID = "usr_000000000000000000000000000000aa";

const b64len = (value: string): number => Buffer.from(value, "base64").length;

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface MockPerson {
  userId: string;
  displayName: string | null;
  email: string | null;
  role: string;
}

interface MockDevice {
  id: string;
  name: string;
  registrationId: number;
  identityKey: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  deviceNumber?: number;
  oneTime: number;
  kyberOneTime: number;
}

export interface MockOptions {
  /** Serve GET …/directory (names for every member). Off: 404, as before UP-6. */
  directory?: boolean;
  /** Serve GET /v1/invitations/mine. Off: 404. */
  myInvitations?: { id: string; organization: { id: string; name: string }; role: string; invitedBy: { displayName: string | null }; expiresAt: string }[] | null;
  organizations?: { id: string; name: string; slug: string; createdAt: string }[];
  /** Return `deviceNumber` with a registered device. */
  deviceNumber?: number | null;
}

export class MockApi {
  readonly requests: RecordedRequest[] = [];
  readonly unhandled: string[] = [];
  readonly blocked: string[] = [];
  /** up-safety SF-2: reports posted to the owners. */
  readonly reports: unknown[] = [];
  user = {
    id: SELF_ID,
    email: "asha@example.com",
    displayName: "Asha Rao" as string | null,
    lastOrgSlug: null as string | null,
    /** The account's numbers (up-phone PH-4); left out, as older servers do, unless a test sets it. */
    phones: undefined as string[] | undefined,
  };
  organizations: { id: string; name: string; slug: string; createdAt: string }[];
  /** What GET /v1/auth/methods answers (up-phone); ["phone"] is phone only. */
  methods: string[] = ["phone", "email", "oauth"];
  people: MockPerson[] = [
    { userId: SELF_ID, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: "usr_000000000000000000000000000000b1", displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: "usr_000000000000000000000000000000c2", displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
    { userId: "usr_000000000000000000000000000000d3", displayName: "Dmitri Volkov", email: "dmitri@example.com", role: "viewer" },
    { userId: "usr_000000000000000000000000000000e4", displayName: null, email: "elif.kaya@example.com", role: "viewer" },
  ];
  devices: MockDevice[] = [];
  conversations: { id: string; kind: string; createdBy: string; createdAt: string; members: { userId: string; role: string; joinedAt: string }[] }[] = [];
  invitations: { id: string; email: string; role: string; status: string; invitedBy: string; expiresAt: string; createdAt: string; acceptedAt: null; revokedAt: null }[] = [];
  private serial = 0;

  constructor(private readonly options: MockOptions = {}) {
    this.organizations = options.organizations ?? [
      { id: ORG_ID, name: "Harbour Street", slug: "harbour-street", createdAt: "2026-11-01T09:00:00.000Z" },
    ];
  }

  /** Answer the API from here, and refuse everything else that is not this machine. */
  async install(context: BrowserContext): Promise<void> {
    await context.route(
      // Network URLs only: WebKit also routes blob: URLs, whose hostname is empty.
      (url) =>
        /^(https?|wss?):$/.test(url.protocol) && !["localhost", "127.0.0.1"].includes(url.hostname) && !url.hostname.endsWith(".localhost"),
      (route) => {
        this.blocked.push(route.request().url());
        return route.abort();
      },
    );
    await context.route(/^https:\/\/up-api-edge-[a-z]+\.[a-z0-9-]+\.workers\.dev\//, (route) => this.handle(route));
    // The device socket (UP3): an empty mailbox that answers pings.
    await context.routeWebSocket(/\/devices\/dev_[0-9a-f]{32}\/socket$/, (ws) => {
      const deviceId = /\/devices\/(dev_[0-9a-f]{32})\/socket$/.exec(ws.url())![1];
      ws.send(JSON.stringify({ v: 1, type: "hello", deviceId, pending: 0 }));
      ws.onMessage((message) => {
        if (message === '{"v":1,"type":"ping"}') ws.send('{"v":1,"type":"pong"}');
      });
    });
  }

  /** A session that exists only in this browser profile's localStorage. */
  async signIn(context: BrowserContext): Promise<void> {
    await context.addInitScript(() => {
      if (window.sessionStorage.getItem("e2e.seeded")) return;
      window.sessionStorage.setItem("e2e.seeded", "1");
      window.localStorage.setItem("up.next.token", "e2e-mock-session");
    });
  }

  calls(method: string, pattern: RegExp): RecordedRequest[] {
    return this.requests.filter((request) => request.method === method && pattern.test(request.path));
  }

  /** A device registered from some other browser, with another identity key. */
  seedOtherDevice(name = "Firefox on Windows"): MockDevice {
    const identity = Buffer.concat([Buffer.from([0x05]), Buffer.alloc(32, 0x42)]).toString("base64");
    const device: MockDevice = {
      id: `dev_${String(++this.serial).padStart(32, "f")}`,
      name,
      registrationId: 4242,
      identityKey: identity,
      createdAt: "2026-11-20T08:00:00.000Z",
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      revokedAt: null,
      oneTime: 100,
      kyberOneTime: 100,
    };
    this.devices.push(device);
    return device;
  }

  private active(): MockDevice[] {
    return this.devices.filter((device) => !device.revokedAt);
  }

  private async handle(route: Route): Promise<void> {
    const request = route.request();
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-expose-headers": "*",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });

    const url = new URL(request.url());
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    this.requests.push({ method: request.method(), path: url.pathname, body });

    const send = (status: number, payload: unknown) =>
      route.fulfill({
        status,
        headers: { ...cors, "content-type": "application/json", "x-request-id": "req_e2e" },
        body: JSON.stringify(payload),
      });
    const ok = (data: unknown, status = 200) => send(status, { data, meta: { requestId: "req_e2e", cursor: null } });
    const fail = (status: number, code: string, message: string) =>
      send(status, { error: { code, message, details: {}, requestId: "req_e2e" } });

    if ((await request.headerValue("authorization")) !== "Bearer e2e-mock-session" && !url.pathname.startsWith("/v1/auth/oauth")) {
      return fail(401, "unauthenticated", "Authentication required");
    }

    const result = this.respond(request.method(), url.pathname, body);
    if (!result) {
      this.unhandled.push(`${request.method()} ${url.pathname}`);
      return fail(404, "not_found", `Route not found: ${url.pathname}`);
    }
    if ("error" in result) return fail(result.status, result.error, result.message);
    return ok(result.data, result.status ?? 200);
  }

  private respond(
    method: string,
    path: string,
    body: unknown,
  ): { data: unknown; status?: number } | { error: string; status: number; message: string } | null {
    const notFound = { error: "not_found", status: 404, message: "Not found" } as const;
    if (path === "/v1/auth/oauth/providers") return { data: { providers: [] } };
    // Bot chats (up-bots): none, unless a test routes /v1/bots itself.
    if (path === "/v1/bots/chats") return { data: { chats: [] } };
    if (path === "/v1/auth/methods") return { data: { methods: this.methods } };
    if (path === "/v1/auth/profile") {
      if (method === "PATCH") Object.assign(this.user, body);
      return { data: { user: this.user } };
    }
    // Add a number (up-phone PH-4): the code is always 482913.
    if (path === "/v1/auth/phone/add/start" && method === "POST") {
      return {
        data: {
          challengeId: "chl_add",
          expiresAt: "2026-12-10T10:05:00.000Z",
          resendAfter: "2026-12-10T10:00:30.000Z",
          maskedPhone: "+44 •••• ••0123",
          delivery: { mode: "local_debug", code: "482913" },
        },
      };
    }
    if (path === "/v1/auth/phone/add/verify" && method === "POST") {
      const { code } = body as { code: string };
      if (code !== "482913") return { error: "invalid_code", status: 400, message: "That code isn't right" };
      this.user.phones = [...(this.user.phones ?? []), "+447700900123"];
      return { data: { phone: "+447700900123" } };
    }
    if (path === "/v1/invitations/mine" && method === "GET") {
      return this.options.myInvitations ? { data: this.options.myInvitations } : notFound;
    }
    if (path === "/v1/organizations") {
      if (method === "GET") return { data: { organizations: this.organizations } };
      if (method === "POST") {
        const name = String((body as { name?: unknown }).name ?? "");
        const organization = {
          id: ORG_ID,
          name,
          slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
          createdAt: "2026-12-10T10:00:00.000Z",
        };
        this.organizations.push(organization);
        this.people = this.people.filter((person) => person.userId === SELF_ID);
        return { data: { organization, membership: { role: "owner", joinedAt: organization.createdAt } }, status: 201 };
      }
    }

    const scoped = /^\/v1\/organizations\/([^/]+)(\/.*)?$/.exec(path);
    if (!scoped) return null;
    if (!this.organizations.some((organization) => organization.id === scoped[1])) return notFound;
    const rest = scoped[2] ?? "";

    if (rest === "/directory" && method === "GET") {
      if (!this.options.directory) return notFound;
      return {
        data: {
          members: this.people.map((person) => ({ ...person, joinedAt: "2026-11-02T09:00:00.000Z" })),
        },
      };
    }
    if (rest === "/members" && method === "GET") {
      return {
        data: {
          members: this.people.map((person, index) => ({
            id: `mem_${String(index).padStart(32, "0")}`,
            subjectType: "user",
            subjectId: person.userId,
            status: "active",
            joinedAt: "2026-11-02T09:00:00.000Z",
            roles: [{ role: person.role, scopeKind: "organization" }],
          })),
        },
      };
    }
    if (rest === "/invitations") {
      if (method === "GET") return { data: { invitations: this.invitations } };
      if (method === "POST") {
        const { email, phone, role } = body as { email?: string; phone?: string; role: string };
        const invitation = {
          id: `inv_${String(++this.serial).padStart(32, "0")}`,
          email: phone ? `${phone}@phone.up.invalid` : email!,
          role,
          status: "pending",
          invitedBy: SELF_ID,
          expiresAt: "2026-12-17T10:00:00.000Z",
          createdAt: "2026-12-10T10:00:00.000Z",
          acceptedAt: null,
          revokedAt: null,
        };
        this.invitations.push(invitation);
        return { data: { invitation, delivery: { mode: phone ? "share" : "local_debug", token: "ab".repeat(32) } }, status: 201 };
      }
    }

    if (rest === "/devices") {
      if (method === "GET") return { data: { devices: this.active().map(publicDevice) } };
      if (method === "POST") {
        const request = body as {
          registrationId: number;
          identityKey: string;
          name: string;
          oneTimePreKeys: unknown[];
          kyberOneTimePreKeys: unknown[];
          replaceIdentity?: boolean;
        };
        const others = this.active().filter((device) => device.identityKey !== request.identityKey);
        const revokedDeviceIds: string[] = [];
        if (others.length > 0) {
          if (!request.replaceIdentity) {
            return { error: "identity_key_mismatch", status: 409, message: "This member has a device with a different identity key" };
          }
          for (const device of others) {
            device.revokedAt = "2026-12-10T10:00:00.000Z";
            revokedDeviceIds.push(device.id);
          }
        }
        const device: MockDevice = {
          id: `dev_${String(++this.serial).padStart(32, "0")}`,
          name: request.name,
          registrationId: request.registrationId,
          identityKey: request.identityKey,
          createdAt: "2026-12-10T10:00:00.000Z",
          lastSeenAt: "2026-12-10T10:00:00.000Z",
          revokedAt: null,
          oneTime: request.oneTimePreKeys.length,
          kyberOneTime: request.kyberOneTimePreKeys.length,
          ...(this.options.deviceNumber ? { deviceNumber: this.options.deviceNumber } : {}),
        };
        this.devices.push(device);
        return {
          data: {
            device: publicDevice(device),
            revokedDeviceIds,
            prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime },
          },
          status: 201,
        };
      }
    }

    // Conversations (UP3): direct ones, enough for opening a chat.
    if (rest === "/status" && method === "GET") return { data: { items: [] } }; // UP7: nobody has posted
    if (rest === "/conversations") {
      if (method === "GET") return { data: { conversations: this.conversations } };
      if (method === "POST") {
        const other = String((body as { userId?: unknown }).userId ?? "");
        const existing = this.conversations.find((c) => c.members.some((m) => m.userId === other));
        if (existing) return { data: { conversation: existing } };
        const conversation = {
          id: `cnv_${String(++this.serial).padStart(32, "0")}`,
          kind: "direct",
          createdBy: SELF_ID,
          createdAt: "2026-12-10T10:00:00.000Z",
          members: [SELF_ID, other].map((userId) => ({ userId, role: "member", joinedAt: "2026-12-10T10:00:00.000Z" })),
        };
        this.conversations.push(conversation);
        return { data: { conversation }, status: 201 };
      }
    }
    // Opening a chat learns its device list with an empty, ephemeral send (UP-11).
    // Nobody else here has a device, so the list is empty and nothing is delivered.
    // up-flow FL-2: nothing is muted in this mock.
    if (rest === "/conversation-mutes" && method === "GET") return { data: { mutes: [] } };
    // up-safety SF-1: nobody is blocked.
    if (rest === "/blocks" && method === "GET") return { data: { blocks: [] } };
    // up-safety SF-2: a report to the owners is taken and kept for the test to read.
    if (rest === "/reports" && method === "GET") return { data: { reports: [] } };
    if (rest === "/reports" && method === "POST") {
      this.reports.push(body);
      return { status: 201, data: { report: { id: `rpt_${String(this.reports.length).padStart(32, "0")}`, createdAt: new Date().toISOString() } } };
    }
    const sendRoute = /^\/conversations\/(cnv_[0-9a-f]{32})\/messages$/.exec(rest);
    if (sendRoute && method === "POST") {
      if (!this.conversations.some((c) => c.id === sendRoute[1])) return notFound;
      return { data: { sentAt: "2026-12-10T10:00:00.000Z", envelopes: [], dropped: [] }, status: 201 };
    }
    if (/^\/devices\/dev_[0-9a-f]{32}\/socket-tickets$/.test(rest) && method === "POST") {
      return { data: { ticket: "t".repeat(43), expiresAt: "2026-12-10T10:00:30.000Z" }, status: 201 };
    }

    const deviceRoute = /^\/devices\/(dev_[0-9a-f]{32})(\/prekeys(\/count)?)?$/.exec(rest);
    if (deviceRoute) {
      const device = this.active().find((candidate) => candidate.id === deviceRoute[1]);
      if (!device) return notFound;
      if (!deviceRoute[2] && method === "DELETE") {
        device.revokedAt = "2026-12-10T10:00:00.000Z";
        return { data: { device: publicDevice(device) } };
      }
      if (deviceRoute[3] && method === "GET") {
        return { data: { prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime } } };
      }
      if (deviceRoute[2] && !deviceRoute[3] && method === "PUT") {
        const upload = body as { oneTimePreKeys?: unknown[]; kyberOneTimePreKeys?: unknown[] };
        device.oneTime += upload.oneTimePreKeys?.length ?? 0;
        device.kyberOneTime += upload.kyberOneTimePreKeys?.length ?? 0;
        return { data: { prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime } } };
      }
    }
    return null;
  }
}

function publicDevice(device: MockDevice) {
  const { id, name, registrationId, identityKey, createdAt, lastSeenAt, revokedAt, deviceNumber } = device;
  return {
    id,
    name,
    registrationId,
    identityKey,
    createdAt,
    lastSeenAt,
    revokedAt,
    ...(deviceNumber !== undefined ? { deviceNumber } : {}),
  };
}

/** The decoded sizes of the keys in a registration or a top-up, for assertions. */
export function keySizes(keys: { publicKey: string; signature?: string }[]): { publicKey: number[]; signature: number[] } {
  return {
    publicKey: [...new Set(keys.map((key) => b64len(key.publicKey)))],
    signature: [...new Set(keys.map((key) => (key.signature ? b64len(key.signature) : 0)))],
  };
}

export { b64len };
