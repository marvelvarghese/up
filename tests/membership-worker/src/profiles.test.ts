/**
 * Profiles (up-messenger UP7, task UP-9), end to end: the about line and the
 * profile photo, the rule that a photo is served only to someone who shares a
 * workspace with its owner, the membership batch check behind that rule, and
 * the admin members list with a full page of 100 (which bound 101 parameters).
 *
 * Every request goes through the real api-edge entry to the real identity and
 * membership routers and the real policy engine, on one real SQLite database
 * behind a binding that, like D1, refuses more than 100 bound parameters
 * (./people-harness.ts).
 */

import { randomBytes } from "node:crypto";
import { PROFILE_LIMITS, INTERNAL_ACTIVE_MEMBERS_PATH } from "@saas/contracts/people";
import { createStack, callMembership, json, uuidOf, type Stack, type Person } from "./people-harness";

interface DirectoryMemberBody {
  userId: string;
  about: string;
  photo: { url: string; version: string } | null;
}
interface ErrorBody {
  error: { code: string; message: string };
}

// ── Image bytes ─────────────────────────────────────────────

function webp(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(randomBytes(size));
  bytes.set(Buffer.from("RIFF"), 0);
  new DataView(bytes.buffer).setUint32(4, size - 8, true);
  bytes.set(Buffer.from("WEBPVP8 "), 8);
  return bytes;
}

function jpeg(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(randomBytes(size));
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return bytes;
}

function png(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(randomBytes(size));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

let stack: Stack;
let owner: Person;
let org: string;

beforeEach(async () => {
  stack = createStack();
  owner = await stack.signIn("olive@up.test", "Olive Owner");
  org = await stack.createWorkspace(owner, "Hill Walkers");
});

afterEach(() => stack.close());

const putPhoto = (who: Person, bytes: Uint8Array, type: string) =>
  stack.api("PUT", "/v1/auth/profile/photo", who.token, bytes, { "content-type": type });
const memberPhoto = (who: Person | null, userId: string, query = "", orgId = org, headers: Record<string, string> = {}) =>
  stack.api("GET", `/v1/organizations/${orgId}/members/${userId}/photo${query}`, who?.token ?? null, undefined, headers);
async function directoryEntry(reader: Person, userId: string, orgId = org): Promise<DirectoryMemberBody> {
  const response = await stack.api("GET", `/v1/organizations/${orgId}/directory`, reader.token);
  expect(response.status).toBe(200);
  const members = (await json<{ data: { members: DirectoryMemberBody[] } }>(response)).data.members;
  return members.find((m) => m.userId === userId)!;
}

// ── The about line ──────────────────────────────────────────

describe("the about line", () => {
  it("is set with PATCH /v1/auth/profile, trimmed, and every member sees it in the directory", async () => {
    const bea = await stack.addMember(owner, org, "bea@up.test", "viewer", "Bea");
    const patched = await stack.api("PATCH", "/v1/auth/profile", bea.token, { about: "  Out on the hill till Sunday  " });
    expect(patched.status).toBe(200);
    expect((await json<{ data: { user: { about: string } } }>(patched)).data.user.about).toBe("Out on the hill till Sunday");

    expect((await directoryEntry(owner, bea.userId)).about).toBe("Out on the hill till Sunday");
    expect((await directoryEntry(bea, owner.userId)).about).toBe("");
    const profile = await stack.api("GET", "/v1/auth/profile", bea.token);
    expect((await json<{ data: { user: { about: string } } }>(profile)).data.user.about).toBe("Out on the hill till Sunday");
  });

  it("takes 140 characters (counted as code points) and refuses 141, a line break or a non-string", async () => {
    const ok = "🙂".repeat(140);
    expect((await stack.api("PATCH", "/v1/auth/profile", owner.token, { about: ok })).status).toBe(200);
    for (const about of ["x".repeat(141), "two\nlines", "tab\there", 42, ["a"]]) {
      const res = await stack.api("PATCH", "/v1/auth/profile", owner.token, { about });
      expect([JSON.stringify(about).slice(0, 20), res.status]).toEqual([JSON.stringify(about).slice(0, 20), 422]);
    }
    expect((await directoryEntry(owner, owner.userId)).about).toBe(ok);
  });

  it("is cleared by null or an empty string", async () => {
    await stack.api("PATCH", "/v1/auth/profile", owner.token, { about: "Busy" });
    expect((await stack.api("PATCH", "/v1/auth/profile", owner.token, { about: null })).status).toBe(200);
    expect((await directoryEntry(owner, owner.userId)).about).toBe("");
    await stack.api("PATCH", "/v1/auth/profile", owner.token, { about: "Busy" });
    await stack.api("PATCH", "/v1/auth/profile", owner.token, { about: "   " });
    expect((await directoryEntry(owner, owner.userId)).about).toBe("");
  });
});

// ── Uploading a photo ───────────────────────────────────────

describe("PUT /v1/auth/profile/photo", () => {
  it("stores a WebP and a JPEG, answers the version and the URL, and the profile and directory carry it", async () => {
    const res = await putPhoto(owner, webp(2048), "image/webp");
    expect(res.status).toBe(200);
    const photo = (await json<{ data: { photo: { url: string; version: string; contentType: string; size: number } } }>(res)).data.photo;
    expect(photo).toEqual({
      url: `/v1/auth/profile/photo?v=${photo.version}`,
      version: expect.stringMatching(/^[0-9a-f]{32}$/),
      contentType: "image/webp",
      size: 2048,
    });
    const profile = await json<{ data: { user: { photo: unknown } } }>(await stack.api("GET", "/v1/auth/profile", owner.token));
    expect(profile.data.user.photo).toEqual({ url: photo.url, version: photo.version });
    expect((await directoryEntry(owner, owner.userId)).photo).toEqual({
      url: `/v1/organizations/${org}/members/${owner.userId}/photo?v=${photo.version}`,
      version: photo.version,
    });

    // A new picture is a new version and a new URL.
    const again = await putPhoto(owner, jpeg(4096), "image/jpeg; charset=binary");
    expect(again.status).toBe(200);
    const next = (await json<{ data: { photo: { version: string; contentType: string } } }>(again)).data.photo;
    expect(next.contentType).toBe("image/jpeg");
    expect(next.version).not.toBe(photo.version);
    expect((await directoryEntry(owner, owner.userId)).photo!.version).toBe(next.version);
  });

  it("takes exactly 64 KiB and refuses a byte more (413), storing nothing", async () => {
    expect((await putPhoto(owner, jpeg(PROFILE_LIMITS.photoMaxBytes), "image/jpeg")).status).toBe(200);
    await stack.api("DELETE", "/v1/auth/profile/photo", owner.token);
    const over = await putPhoto(owner, jpeg(PROFILE_LIMITS.photoMaxBytes + 1), "image/jpeg");
    expect(over.status).toBe(413);
    expect(stack.database.all("SELECT * FROM identity_profile_photos")).toEqual([]);
  });

  it.each([
    ["a PNG renamed as WebP", () => png(1000), "image/webp"],
    ["a PNG renamed as JPEG", () => png(1000), "image/jpeg"],
    ["a JPEG sent as WebP", () => jpeg(1000), "image/webp"],
    ["a WebP sent as JPEG", () => webp(1000), "image/jpeg"],
    ["a PNG sent as PNG", () => png(1000), "image/png"],
    ["a WebP whose RIFF length lies", () => webp(1000).slice(0, 900), "image/webp"],
    ["text", () => new TextEncoder().encode("<svg onload=alert(1)>"), "image/webp"],
    ["an SVG", () => new TextEncoder().encode("<svg/>"), "image/svg+xml"],
    ["no content type", () => jpeg(100), ""],
  ])("refuses %s (415), storing nothing", async (_label, bytes, type) => {
    const res = await putPhoto(owner, bytes(), type);
    expect(res.status).toBe(415);
    expect((await json<ErrorBody>(res)).error.code).toBe("unsupported_media_type");
    expect(stack.database.all("SELECT * FROM identity_profile_photos")).toEqual([]);
  });

  it("refuses an empty body (422) and no session (401)", async () => {
    expect((await putPhoto(owner, new Uint8Array(0), "image/jpeg")).status).toBe(422);
    expect((await stack.api("PUT", "/v1/auth/profile/photo", null, jpeg(100), { "content-type": "image/jpeg" })).status).toBe(401);
  });

  it("DELETE removes it: the directory says null and the URL answers 404", async () => {
    const bea = await stack.addMember(owner, org, "bea@up.test");
    await putPhoto(owner, webp(500), "image/webp");
    const url = (await directoryEntry(bea, owner.userId)).photo!.url;
    const res = await stack.api("DELETE", "/v1/auth/profile/photo", owner.token);
    expect(res.status).toBe(200);
    expect((await json<{ data: unknown }>(res)).data).toEqual({ photo: null, deleted: true });
    expect((await directoryEntry(bea, owner.userId)).photo).toBeNull();
    expect((await stack.api("GET", url, bea.token)).status).toBe(404);
    expect((await stack.api("GET", "/v1/auth/profile/photo", owner.token)).status).toBe(404);
    const twice = await stack.api("DELETE", "/v1/auth/profile/photo", owner.token);
    expect((await json<{ data: unknown }>(twice)).data).toEqual({ photo: null, deleted: false });
  });

  it("the owner reads their own photo back through /v1/auth/profile/photo", async () => {
    const bytes = jpeg(777);
    await putPhoto(owner, bytes, "image/jpeg");
    const res = await stack.api("GET", "/v1/auth/profile/photo", owner.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  });
});

// ── Who may see a photo ─────────────────────────────────────

describe("GET /v1/organizations/{org}/members/{user}/photo", () => {
  let bea: Person;
  let bytes: Uint8Array;
  let version: string;

  beforeEach(async () => {
    bea = await stack.addMember(owner, org, "bea@up.test", "viewer", "Bea");
    bytes = webp(3000);
    const res = await putPhoto(bea, bytes, "image/webp");
    version = (await json<{ data: { photo: { version: string } } }>(res)).data.photo.version;
  });

  it("serves the bytes to a member of the workspace, cacheable privately for a day at the versioned URL", async () => {
    const res = await memberPhoto(owner, bea.userId, `?v=${version}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("etag")).toBe(`"${version}"`);
    expect(res.headers.get("cache-control")).toBe(`private, max-age=${PROFILE_LIMITS.photoMaxAgeSeconds}, immutable`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("without the version (or with a stale one) the browser must revalidate, and the ETag makes it a 304", async () => {
    for (const query of ["", "?v=stale"]) {
      const res = await memberPhoto(owner, bea.userId, query);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-cache");
    }
    const conditional = await memberPhoto(owner, bea.userId, "", org, { "if-none-match": `"${version}"` });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe("");
    expect((await memberPhoto(owner, bea.userId, "", org, { "if-none-match": '"other"' })).status).toBe(200);
  });

  it("the owner may read their own through the workspace too", async () => {
    expect((await memberPhoto(bea, bea.userId, `?v=${version}`)).status).toBe(200);
  });

  it("answers 404 to anyone who does not share this workspace with the owner, exactly as for a missing photo", async () => {
    const stranger = await stack.signIn("stranger@up.test");
    const elsewhere = await stack.signIn("cy@up.test", "Cy");
    const otherOrg = await stack.createWorkspace(elsewhere, "Other");

    const refused = [
      await memberPhoto(stranger, bea.userId),
      // A member of another workspace, naming their own workspace: Bea is not in it.
      await memberPhoto(elsewhere, bea.userId, "", otherOrg),
      // ... and naming Bea's: they are not in it.
      await memberPhoto(elsewhere, bea.userId),
    ];
    const missing = await memberPhoto(bea, owner.userId); // Olive has no photo.
    for (const res of [...refused, missing]) {
      expect(res.status).toBe(404);
      expect((await json<ErrorBody>(res)).error.code).toBe("not_found");
    }
    expect((await memberPhoto(null, bea.userId)).status).toBe(401);
  });

  it("stops serving once the owner leaves, and stops serving a member who leaves", async () => {
    const cy = await stack.addMember(owner, org, "cy@up.test");
    expect((await memberPhoto(cy, bea.userId)).status).toBe(200);
    expect((await stack.api("DELETE", `/v1/organizations/${org}/members/me`, cy.token)).status).toBe(200);
    expect((await memberPhoto(cy, bea.userId)).status).toBe(404);

    expect((await stack.api("DELETE", `/v1/organizations/${org}/members/me`, bea.token)).status).toBe(200);
    expect((await memberPhoto(owner, bea.userId)).status).toBe(404);
  });

  it("asks membership ONE question for both people", async () => {
    stack.membershipLookups.length = 0;
    expect((await memberPhoto(owner, bea.userId)).status).toBe(200);
    expect(stack.membershipLookups).toEqual([INTERNAL_ACTIVE_MEMBERS_PATH]);
  });

  it("is a 404 for ids that are not ids, and GET only", async () => {
    expect((await memberPhoto(owner, "nobody")).status).toBe(404);
    expect((await memberPhoto(owner, bea.userId, "", "org_nope")).status).toBe(404);
    expect((await stack.api("PUT", `/v1/organizations/${org}/members/${bea.userId}/photo`, owner.token, jpeg(10), { "content-type": "image/jpeg" })).status).toBe(405);
  });

  it("refuses an API key's actor (403), straight at identity-worker", async () => {
    const { route } = await import("@identity-worker/router");
    const res = await route(
      new Request(`https://identity.internal/v1/organizations/${org}/members/${bea.userId}/photo`, {
        headers: { "x-actor-subject-id": "sp_1", "x-actor-subject-type": "service_principal" },
      }),
      stack.identityEnv,
    );
    expect(res.status).toBe(403);
  });
});

// ── The membership batch check ──────────────────────────────

describe("POST /v1/internal/membership/active-members", () => {
  it("answers which subjects are active members, with their role facts, and only those", async () => {
    const bea = await stack.addMember(owner, org, "bea@up.test", "admin");
    const cy = await stack.addMember(owner, org, "cy@up.test");
    await stack.api("DELETE", `/v1/organizations/${org}/members/me`, cy.token);
    const stranger = await stack.signIn("dee@up.test");

    const res = await callMembership(stack.membershipEnv, "POST", INTERNAL_ACTIVE_MEMBERS_PATH, null, {
      orgId: uuidOf(org),
      subjectIds: [owner.userId, bea.userId, cy.userId, stranger.userId, owner.userId, "usr_unknown"],
    });
    expect(res.status).toBe(200);
    const members = (await json<{ data: { members: { subjectId: string; memberships: { role: string }[] }[] } }>(res)).data.members;
    expect(members.map((m) => m.subjectId).sort()).toEqual([owner.userId, bea.userId].sort());
    expect(members.find((m) => m.subjectId === bea.userId)!.memberships).toEqual([
      { kind: "role_assignment", role: "admin", scope: { kind: "organization", orgId: uuidOf(org) } },
    ]);
  });

  it("answers 150 ids in one call, validates, caps at 500, and is POST only", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `usr_${String(i).padStart(32, "0")}`);
    const res = await callMembership(stack.membershipEnv, "POST", INTERNAL_ACTIVE_MEMBERS_PATH, null, {
      orgId: uuidOf(org),
      subjectIds: [...ids, owner.userId],
    });
    expect(res.status).toBe(200);
    expect((await json<{ data: { members: unknown[] } }>(res)).data.members).toHaveLength(1);

    const call = (body: unknown) => callMembership(stack.membershipEnv, "POST", INTERNAL_ACTIVE_MEMBERS_PATH, null, body);
    expect((await call({ subjectIds: [] })).status).toBe(422);
    expect((await call({ orgId: uuidOf(org), subjectIds: "x" })).status).toBe(422);
    expect((await call({ orgId: uuidOf(org), subjectIds: [1] })).status).toBe(422);
    expect((await call({ orgId: uuidOf(org), subjectIds: Array(501).fill(owner.userId) })).status).toBe(422);
    expect((await callMembership(stack.membershipEnv, "GET", INTERNAL_ACTIVE_MEMBERS_PATH, null)).status).toBe(405);
  });

  it("is not reachable from the internet: the edge does not route it, and a public hostname gets 404", async () => {
    const viaEdge = await stack.api("POST", INTERNAL_ACTIVE_MEMBERS_PATH, owner.token, { orgId: uuidOf(org), subjectIds: [owner.userId] });
    expect(viaEdge.status).toBe(404);
    const publicHost = await callMembership(
      stack.membershipEnv,
      "POST",
      INTERNAL_ACTIVE_MEMBERS_PATH,
      null,
      { orgId: uuidOf(org), subjectIds: [owner.userId] },
      "https://up-membership-worker-prod.cookpool.workers.dev",
    );
    expect(publicHost.status).toBe(404);
  });
});

// ── The admin's members list with a full page ───────────────

describe("GET /v1/organizations/{org}/members?limit=100 (the baseline bound 101 parameters)", () => {
  it("answers a full page of 100 members on a database that refuses more than 100 bound parameters", async () => {
    const orgUuid = uuidOf(org);
    const member = stack.database.db.prepare(
      "INSERT INTO membership_organization_members (id, org_id, subject_id, status, created_at) VALUES (?, ?, ?, 'active', ?)",
    );
    const role = stack.database.db.prepare(
      "INSERT INTO membership_role_assignments (id, org_id, subject_id, role) VALUES (?, ?, ?, 'viewer')",
    );
    for (let i = 0; i < 120; i++) {
      const subject = `usr_${String(i + 1).padStart(32, "0")}`;
      member.run(crypto.randomUUID(), orgUuid, subject, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
      role.run(crypto.randomUUID(), orgUuid, subject);
    }
    const res = await stack.api("GET", `/v1/organizations/${org}/members?limit=100`, owner.token);
    expect(res.status).toBe(200);
    const body = await json<{ data: { members: { roles: { role: string }[] }[] }; meta: { cursor: string | null } }>(res);
    expect(body.data.members).toHaveLength(100);
    // Every member's roles came back, from the one batched role lookup.
    expect(body.data.members.every((m) => m.roles.length === 1)).toBe(true);
    expect(body.meta.cursor).not.toBeNull();
  });
});
