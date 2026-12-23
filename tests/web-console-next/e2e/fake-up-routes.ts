// Puts the in-process FakeUpServer behind a browser context: every request to
// an api-edge host is answered by it (in the edge's { data, meta } / { error }
// envelopes), and the device socket is a routed WebSocket speaking frame
// protocol v1. Each context is one member: its session token names them.
// Anything else off this machine is refused.
import type { BrowserContext, Route, WebSocketRoute } from "@playwright/test";
import { FakeUpServer, type FakePerson } from "./fake-up-server";

export const CHAT_ORG = {
  id: "org_0000000000000000000000000000c0de",
  name: "Harbour Street",
  slug: "harbour-street",
  createdAt: "2026-11-01T09:00:00.000Z",
};

export const ASHA: FakePerson = { userId: "usr_000000000000000000000000000000aa", displayName: "Asha Rao", email: "asha@example.com", role: "owner" };
export const BEN: FakePerson = { userId: "usr_000000000000000000000000000000b1", displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" };
export const CHIARA: FakePerson = { userId: "usr_000000000000000000000000000000c2", displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" };

/** This machine: localhost, 127.0.0.1, or a name under .localhost (which a browser resolves to it). */
const isLocal = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost");

const API = /^https:\/\/up-api-edge-[a-z]+\.[a-z0-9-]+\.workers\.dev\//;

export class FakeUpNetwork {
  readonly server: FakeUpServer;
  readonly blocked: string[] = [];
  readonly unhandled: string[] = [];
  /** Sockets opened, per member: for asserting the subprotocols. */
  readonly sockets: { userId: string; protocols: string[] }[] = [];
  /** UP7: every PATCH of a profile, and every photo fetched (`viewer->owner`). */
  readonly profilePatches: { userId: string; body: unknown }[] = [];
  readonly photoFetches: string[] = [];
  /** up-safety SF-2: members an owner removed, by account id. */
  readonly removedMembers: string[] = [];
  /** up-safety SF-2: bots that exist, for the owners' queue. */
  readonly bots: { id: string; username: string; ownerUserId: string; status: "active" | "suspended" }[] = [];
  /** Attachments by id: the ciphertext and who uploaded it. Shared by everyone using these routes. */
  readonly attachments = new Map<string, { bytes: Uint8Array; uploader: string }>();
  /** `${userId}->${attachmentId}` for every attachment download. */
  readonly attachmentFetches: string[] = [];
  /** While set, attachment downloads wait for it: a test can look at the preview first. */
  attachmentGate: Promise<void> | null = null;
  /** While true, uploads fail as they do with no connection (up-media MD-1). */
  uploadsDown = false;
  /** Upload tries refused while `uploadsDown`. */
  uploadsRefused = 0;
  /** Link previews (up-media MD-5): what the edge would answer for an address, and every time it was asked. */
  readonly linkPages = new Map<string, { url: string; title: string; description?: string; site?: string; imageUrl?: string }>();
  readonly linkImages = new Map<string, { bytes: Uint8Array; type: string }>();
  /** `${userId} page|image ${address}` for every request to the link-preview routes. */
  readonly linkPreviewCalls: string[] = [];

  constructor(people: FakePerson[] = [ASHA, BEN, CHIARA]) {
    this.server = new FakeUpServer(people);
  }

  /** Make `context` a browser signed in as `person`. */
  async install(context: BrowserContext, person: FakePerson): Promise<void> {
    const token = `e2e-${person.userId}`;
    await context.route(
      // Network URLs only: WebKit also routes blob: URLs, whose hostname is empty.
      (url) => /^(https?|wss?):$/.test(url.protocol) && !isLocal(url.hostname) && !API.test(url.href),
      (route) => {
        this.blocked.push(route.request().url());
        return route.abort();
      },
    );
    await context.route(API, (route) => this.handle(route, person, token));
    await context.routeWebSocket(/\/devices\/dev_[0-9a-f]{32}\/socket$/, (ws) => this.socket(ws, person));
    await context.addInitScript((value) => {
      if (window.sessionStorage.getItem("e2e.seeded")) return;
      window.sessionStorage.setItem("e2e.seeded", "1");
      window.localStorage.setItem("up.next.token", value);
    }, token);
  }

  private socket(ws: WebSocketRoute, person: FakePerson): void {
    const deviceId = /\/devices\/(dev_[0-9a-f]{32})\/socket$/.exec(ws.url())![1]!;
    this.sockets.push({ userId: person.userId, protocols: ws.protocols() });
    let open = true;
    const peer = {
      send: (text: string) => {
        if (open) ws.send(text);
      },
      close: (code: number, reason: string) => {
        if (!open) return;
        open = false;
        void ws.close({ code, reason });
      },
    };
    const onFrame = this.server.connect(deviceId, ws.protocols(), peer);
    if (!onFrame) {
      open = false;
      void ws.close({ code: 1011, reason: "refused" });
      return;
    }
    ws.onMessage((message) => onFrame(typeof message === "string" ? message : message.toString("utf8")));
    ws.onClose(() => {
      open = false;
      this.server.disconnect(deviceId, peer);
    });
  }

  private async handle(route: Route, person: FakePerson, token: string): Promise<void> {
    const request = route.request();
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-expose-headers": "*",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(request.url());
    const send = (status: number, payload: unknown) =>
      route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(payload) });
    const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) =>
      send(status, { error: { code, message, details, requestId: "req_e2e" } });

    if (url.pathname === "/v1/auth/oauth/providers") return send(200, { data: { providers: [] }, meta: { requestId: "req_e2e" } });
    // Which sign-in methods are on (up-phone): all of them, as before the switch.
    if (url.pathname === "/v1/bots/chats") return send(200, { data: { chats: [] }, meta: { requestId: "req_e2e" } });
    if (url.pathname === "/v1/auth/methods") return send(200, { data: { methods: ["phone", "email", "oauth"] }, meta: { requestId: "req_e2e" } });
    if ((await request.headerValue("authorization")) !== `Bearer ${token}`) return fail(401, "unauthenticated", "Authentication required");

    // Bots (up-safety SF-2): enough of bots-worker for an owner to look a bot up and suspend it.
    const byName = /^\/v1\/bots\/by-username\/([A-Za-z0-9_]+)$/.exec(url.pathname);
    if (byName && request.method() === "GET") {
      const found = this.bots.find((bot) => bot.username.toLowerCase() === byName[1]!.toLowerCase());
      if (!found) return fail(404, "not_found", "Bot not found");
      return send(200, {
        data: { bot: { id: found.id, username: found.username, displayName: found.username, about: "", description: "", photo: null, commands: [] } },
        meta: { requestId: "req_e2e" },
      });
    }
    const suspension = /^\/v1\/bots\/(bot_[0-9a-f]{32})\/suspension$/.exec(url.pathname);
    if (suspension && request.method() === "DELETE") {
      const found = this.bots.find((bot) => bot.id === suspension[1]);
      if (!found || person.role !== "owner" || found.status !== "suspended") return fail(403, "forbidden", "Not suspended by your workspace", { reason: "not_suspended_by_this_workspace" });
      found.status = "active";
      return send(200, { data: { bot: { id: found.id, status: "active" } }, meta: { requestId: "req_e2e" } });
    }
    if (suspension && request.method() === "POST") {
      const found = this.bots.find((bot) => bot.id === suspension[1]);
      if (!found) return fail(404, "not_found", "Bot not found");
      if (person.role !== "owner") return fail(403, "forbidden", "Only the workspace's owners can suspend a bot");
      if (!this.server.people.has(found.ownerUserId)) {
        return fail(403, "forbidden", "This bot belongs to someone outside your workspace.", { reason: "bot_owner_not_a_member" });
      }
      found.status = "suspended";
      return send(200, { data: { bot: { id: found.id, status: "suspended" } }, meta: { requestId: "req_e2e" } });
    }

    let body: unknown = null;
    const raw = url.pathname === "/v1/auth/profile/photo" && request.method() === "PUT";
    try {
      body = raw ? null : request.postDataJSON();
    } catch {
      body = null;
    }
    const data = (value: unknown, status = 200) => send(status, { data: value, meta: { requestId: "req_e2e", cursor: null } });

    // Link previews (up-media MD-5): the edge's own routes; the address is in the body.
    if (url.pathname === "/v1/link-preview" && request.method() === "POST") {
      const asked = String((body as { url?: unknown } | null)?.url ?? "");
      this.linkPreviewCalls.push(`${person.userId} page ${asked}`);
      return data({ preview: this.linkPages.get(asked) ?? null });
    }
    if (url.pathname === "/v1/link-preview/image" && request.method() === "POST") {
      const asked = String((body as { url?: unknown } | null)?.url ?? "");
      this.linkPreviewCalls.push(`${person.userId} image ${asked}`);
      const image = this.linkImages.get(asked);
      if (!image) return fail(404, "link_image_unavailable", "There is no picture to show.");
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": image.type, "cache-control": "no-store" }, body: Buffer.from(image.bytes) });
    }

    const server = this.server;
    const me = () => {
      const current = server.people.get(person.userId) ?? person;
      const photo = server.photos.get(person.userId);
      return {
        id: person.userId,
        email: current.email,
        displayName: current.displayName,
        lastOrgSlug: null,
        about: server.about.get(person.userId) ?? "",
        photo: photo ? { url: `/v1/auth/profile/photo?v=${photo.version}`, version: photo.version } : null,
      };
    };
    if (url.pathname === "/v1/auth/profile") {
      if (request.method() === "PATCH") {
        const patch = (body ?? {}) as { displayName?: string; about?: string | null };
        this.profilePatches.push({ userId: person.userId, body: patch });
        if (typeof patch.displayName === "string") {
          const current = server.people.get(person.userId);
          if (current) server.people.set(person.userId, { ...current, displayName: patch.displayName });
        }
        if (patch.about !== undefined) {
          const about = (patch.about ?? "").trim();
          if ([...about].length > 140) return fail(422, "validation_failed", "about is too long");
          server.about.set(person.userId, about);
        }
      }
      return data({ user: me() });
    }
    if (url.pathname === "/v1/auth/profile/photo") {
      if (request.method() === "PUT") {
        const result = server.setPhoto(person.userId, request.postDataBuffer() ?? Buffer.alloc(0), (await request.headerValue("content-type")) ?? "");
        if ("error" in result) return fail(result.status, result.error.code, result.error.message);
        return data(result.data);
      }
      if (request.method() === "DELETE") {
        const deleted = server.photos.delete(person.userId);
        return data({ photo: null, deleted });
      }
    }
    if (url.pathname === "/v1/organizations" && request.method() === "GET") return data({ organizations: [CHAT_ORG] });
    if (url.pathname === "/v1/invitations/mine") return fail(404, "not_found", "Not found");

    const scoped = /^\/v1\/organizations\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!scoped || scoped[1] !== CHAT_ORG.id) {
      this.unhandled.push(`${request.method()} ${url.pathname}`);
      return fail(404, "not_found", "Not found");
    }
    const rest = scoped[2] ?? "";
    if (rest === "/directory" && request.method() === "GET") {
      return data({
        members: [...this.server.people.values()].map((p) => ({
          ...p,
          joinedAt: "2026-11-02T09:00:00.000Z",
          about: this.server.about.get(p.userId) ?? "",
          photo: this.server.photoRef(CHAT_ORG.id, p.userId),
        })),
      });
    }
    const photoPath = /^\/members\/(usr_[0-9a-f]+)\/photo$/.exec(rest);
    if (photoPath && request.method() === "GET") {
      const photo = this.server.photos.get(photoPath[1]!);
      this.photoFetches.push(`${person.userId}->${photoPath[1]}`);
      if (!photo || !this.server.people.has(person.userId)) return fail(404, "not_found", "Not found");
      return route.fulfill({
        status: 200,
        headers: { ...cors, "content-type": photo.contentType, etag: photo.version, "cache-control": "private, max-age=86400, immutable" },
        body: photo.bytes,
      });
    }
    if (rest === "/invitations" && request.method() === "GET") return data({ invitations: [] });
    // Membership (up-safety SF-2): owners list members and remove one, by membership id.
    if (rest === "/members" && request.method() === "GET") {
      if (person.role !== "owner" && person.role !== "admin") return fail(403, "forbidden", "Forbidden");
      return data({
        members: [...this.server.people.values()].map((p) => ({ id: `mem_${p.userId.slice(4)}`, subjectId: p.userId, subjectType: "user", role: p.role })),
      });
    }
    const memberPath = /^\/members\/mem_([0-9a-f]{32})$/.exec(rest);
    if (memberPath && request.method() === "DELETE") {
      if (person.role !== "owner") return fail(403, "forbidden", "Forbidden");
      this.removedMembers.push(`usr_${memberPath[1]!}`);
      this.server.people.delete(`usr_${memberPath[1]!}`);
      return data({ removed: true });
    }

    // Attachments (UP5, UP-20): ciphertext in, ciphertext out, uploader-only delete.
    if (rest === "/attachments" && request.method() === "POST") {
      if (this.uploadsDown) {
        this.uploadsRefused++;
        return route.abort("internetdisconnected");
      }
      const bytes = request.postDataBuffer() ?? Buffer.alloc(0);
      const id = `att_${(this.attachments.size + 1).toString(16).padStart(32, "0")}`;
      this.attachments.set(id, { bytes: new Uint8Array(bytes), uploader: person.userId });
      return data({ id, size: bytes.byteLength }, 201);
    }
    const attachmentPath = /^\/attachments\/(att_[0-9a-f]{32})$/.exec(rest);
    if (attachmentPath) {
      const id = attachmentPath[1]!;
      const found = this.attachments.get(id);
      if (request.method() === "GET") {
        this.attachmentFetches.push(`${person.userId}->${id}`);
        if (this.attachmentGate) await this.attachmentGate;
        if (!found) return fail(404, "not_found", "Not found");
        return route.fulfill({
          status: 200,
          headers: { ...cors, "content-type": "application/octet-stream", "cache-control": "private, max-age=31536000, immutable" },
          body: Buffer.from(found.bytes),
        });
      }
      if (request.method() === "DELETE") {
        if (!found || found.uploader !== person.userId) return fail(404, "not_found", "Not found");
        this.attachments.delete(id);
        return data({ deleted: true });
      }
    }

    const result = this.server.route(person.userId, request.method(), rest, url.searchParams, body, (await request.headerValue("idempotency-key")) ?? null);
    if (result === "network") return route.abort("connectionreset");
    if (!result) {
      this.unhandled.push(`${request.method()} ${url.pathname}`);
      return fail(404, "not_found", "Not found");
    }
    if ("error" in result) return fail(result.status, result.error.code, result.error.message, result.error.details);
    return data(result.data, result.status);
  }
}
