import { randomBytes } from "node:crypto";
import { applyRetention, RETENTION_RULES } from "@saas/db/retention";
import { createMembershipAccountRepository } from "@saas/db/membership";
import { createIdentityAccountRepository } from "@saas/db/identity";
import { createSqlExecutor } from "@saas/db/d1";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ALICE,
  BOB,
  ORG_A,
  ORG_A_PUBLIC,
  REPO_ROOT,
  ciphertext,
  createHarness,
  json,
  openDirect,
  registerDevice,
  type Harness,
  type RegisteredDevice,
} from "./helpers";
import { MemoryBucket } from "./memory-bucket";

// up-launch LN-4: deleting an account removes devices, prekeys, mailboxes,
// photos, Status and memberships; every table's retention is documented and
// enforced by the scheduled sweep. The worker routes are exercised here over
// a real SQLite database with every migration applied; the edge's order of
// calls is tested in tests/api-edge.

const ME = "/v1/me/messaging-data";

describe("LN-4: deleting a member's messaging data", () => {
  let h: Harness;
  let phone: RegisteredDevice;
  let laptop: RegisteredDevice;
  let bobPhone: RegisteredDevice;
  let direct: string;

  beforeEach(async () => {
    h = createHarness();
    phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    direct = await openDirect(h, ALICE, BOB);
    // Bob sends Alice two messages; they wait in her devices' Mailboxes.
    for (const text of ["one", "two"]) {
      const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${direct}/messages`, BOB, {
        senderDeviceId: bobPhone.id,
        envelopes: [phone, laptop].map((d) => ({ deviceId: d.id, type: 1, ciphertext: ciphertext(text) })),
      });
      expect(res.status).toBe(201);
    }
    // Alice posts a Status item.
    const status = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/status`, ALICE, {
      authorDeviceId: phone.id,
      ciphertext: randomBytes(100).toString("base64"),
    });
    expect(status.status).toBe(201);
  });
  afterEach(() => h.close());

  it("removes her devices, keys, Status, conversation places and every waiting envelope, and nothing of Bob's", async () => {
    expect(h.mailbox(phone).count("envelopes")).toBe(2);
    const before = h.database.count("messaging_prekeys", `device_id IN ('${phone.uuid}', '${laptop.uuid}')`);
    expect(before).toBeGreaterThan(0);

    const res = await h.call("DELETE", ME, ALICE);
    expect(res.status).toBe(200);
    const { data } = await json<{ data: { deleted: Record<string, number> } }>(res);
    expect(data.deleted).toMatchObject({ devices: 2, mailboxes: 2, statusItems: 1, conversationMemberships: 1, conversations: 0 });

    for (const device of [phone, laptop]) {
      expect(h.mailbox(device).count("envelopes")).toBe(0);
    }
    expect(h.database.count("messaging_devices", `user_id = '${ALICE}'`)).toBe(0);
    expect(h.database.count("messaging_prekeys", `device_id IN ('${phone.uuid}', '${laptop.uuid}')`)).toBe(0);
    expect(h.database.count("messaging_status_items", `author_user_id = '${ALICE}'`)).toBe(0);
    expect(h.database.count("messaging_conversation_members", `user_id = '${ALICE}'`)).toBe(0);

    // Bob keeps his device, his keys and his place in the conversation.
    expect(h.database.count("messaging_devices", `user_id = '${BOB}'`)).toBe(1);
    expect(h.database.count("messaging_prekeys", `device_id = '${bobPhone.uuid}'`)).toBeGreaterThan(0);
    expect(h.database.count("messaging_conversation_members", `user_id = '${BOB}'`)).toBe(1);
  });

  it.each([
    ["with metadata in the listing", true],
    ["looking each object up when the listing has none", false],
  ])("UP-20: deletes every attachment she uploaded, and none of Bob's (%s)", async (_label, listsMetadata) => {
    const bucket = new MemoryBucket({ pageSize: 2, listsMetadata });
    h.env.ATTACHMENTS = bucket as unknown as R2Bucket;
    // As the upload route stores them: `<org>/<id>`, uploader in the metadata.
    const uploaders = [ALICE, BOB, ALICE, ALICE, BOB];
    for (const [i, who] of uploaders.entries()) {
      await bucket.put(`${ORG_A}/att_${String(i).repeat(32)}`, new Uint8Array(randomBytes(32)), { customMetadata: { uploader: who } });
    }
    expect(bucket.objects.size).toBe(5);

    const res = await h.call("DELETE", ME, ALICE);
    expect(res.status).toBe(200);
    const { data } = await json<{ data: { deleted: Record<string, number> } }>(res);
    expect(data.deleted.attachments).toBe(3);
    expect([...bucket.objects.values()].map((o) => o.meta.uploader)).toEqual([BOB, BOB]);
    expect([...bucket.objects.keys()].every((key) => key.startsWith(`${ORG_A}/`))).toBe(true);
  });

  it("reports no attachments where no bucket is bound", async () => {
    const res = await h.call("DELETE", ME, ALICE);
    expect((await json<{ data: { deleted: Record<string, number> } }>(res)).data.deleted.attachments).toBe(0);
  });

  it("is idempotent: a second call deletes nothing and succeeds", async () => {
    expect((await h.call("DELETE", ME, ALICE)).status).toBe(200);
    const again = await h.call("DELETE", ME, ALICE);
    expect(again.status).toBe(200);
    const { data } = await json<{ data: { deleted: Record<string, number> } }>(again);
    expect(data.deleted).toMatchObject({ devices: 0, mailboxes: 0, statusItems: 0 });
  });

  it("deletes a conversation once its last member is gone", async () => {
    expect((await h.call("DELETE", ME, ALICE)).status).toBe(200);
    const res = await h.call("DELETE", ME, BOB);
    expect((await json<{ data: { deleted: { conversations: number } } }>(res)).data.deleted.conversations).toBe(1);
    expect(h.database.count("messaging_conversations")).toBe(0);
  });

  it("needs a person: no actor is 401, an API key is 403, any other method 405", async () => {
    expect((await h.call("DELETE", ME, null)).status).toBe(401);
    expect((await h.call("DELETE", ME, ALICE, undefined, "service_principal")).status).toBe(403);
    expect((await h.call("POST", ME, ALICE, {})).status).toBe(405);
  });
});

describe("LN-4: membership and identity rows of a deleted account", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness({ membershipRows: false });
  });
  afterEach(() => h.close());

  const sql = (text: string, ...params: unknown[]) => h.database.db.prepare(text).run(...(params as never[]));
  const ORG_SOLO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const USER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const now = new Date("2026-12-11T12:00:00.000Z");

  function seedWorkspace(orgId: string, slug: string, members: Array<[subject: string, role: string]>) {
    sql("INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, ?, ?, ?)", orgId, `${slug} team`, slug, slug);
    for (const [subject, role] of members) {
      sql("INSERT INTO membership_organization_members (id, org_id, subject_id) VALUES (?, ?, ?)", randomBytes(16).toString("hex"), orgId, subject);
      sql(
        "INSERT INTO membership_role_assignments (id, org_id, subject_id, role) VALUES (?, ?, ?, ?)",
        randomBytes(16).toString("hex"),
        orgId,
        subject,
        role,
      );
    }
  }

  it("the last owner of a workspace with other members is blocked; nothing is deleted", async () => {
    seedWorkspace(ORG_A, "shared", [[ALICE, "owner"], [BOB, "builder"]]);
    const repo = createMembershipAccountRepository(createSqlExecutor(h.database.binding));
    expect((await repo.blockers(ALICE)).map((w) => w.slug)).toEqual(["shared"]);
    expect(await repo.blockers(BOB)).toEqual([]);
  });

  it("another active owner lifts the block", async () => {
    seedWorkspace(ORG_A, "shared", [[ALICE, "owner"], [BOB, "owner"]]);
    const repo = createMembershipAccountRepository(createSqlExecutor(h.database.binding));
    expect(await repo.blockers(ALICE)).toEqual([]);
  });

  it("purge removes memberships, roles and invitations to them; a workspace they were alone in goes too", async () => {
    seedWorkspace(ORG_A, "shared", [[ALICE, "builder"], [BOB, "owner"]]);
    seedWorkspace(ORG_SOLO, "alices-place", [[ALICE, "owner"]]);
    sql(
      "INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, 'builder', 'h1', ?, '2099-01-01T00:00:00.000Z')",
      "inv-to-alice",
      ORG_A,
      "Alice@Example.com",
      "alice@example.com",
      BOB,
    );
    sql(
      "INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, 'builder', 'h2', ?, '2099-01-01T00:00:00.000Z')",
      "inv-from-solo",
      ORG_SOLO,
      "friend@example.com",
      "friend@example.com",
      ALICE,
    );
    const repo = createMembershipAccountRepository(createSqlExecutor(h.database.binding));
    const deleted = await repo.purge(ALICE, "alice@example.com", now);
    expect(deleted).toEqual({ workspacesDeleted: 1, memberships: 2, roleAssignments: 2, invitationsToThem: 1 });
    expect(h.database.count("membership_organization_members", `subject_id = '${ALICE}'`)).toBe(0);
    expect(h.database.count("membership_role_assignments", `subject_id = '${ALICE}'`)).toBe(0);
    expect(h.database.count("membership_organization_invitations")).toBe(0);
    const solo = h.database.db.prepare("SELECT status, name, slug FROM membership_organizations WHERE id = ?").get(ORG_SOLO) as Record<string, string>;
    expect(solo).toEqual({ status: "deleted", name: "Deleted workspace", slug: `deleted-${ORG_SOLO}` });
    // The shared workspace and Bob are untouched.
    expect(h.database.count("membership_organization_members", `subject_id = '${BOB}'`)).toBe(1);
    expect(h.database.count("membership_organizations", "status = 'active'")).toBe(1);
    expect((await repo.purge(ALICE, "alice@example.com", now)).memberships).toBe(0);
  });

  it("the account goes with its sessions, sign-in codes and history, identities and photo", async () => {
    sql("INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, 'a@x.test', 'a@x.test', 'A')", USER);
    sql("INSERT INTO identity_sessions (id, user_id, token_hash, expires_at) VALUES ('s1', ?, 't', '2099-01-01T00:00:00Z')", USER);
    sql("INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at) VALUES ('c1', ?, 'email_code', 'h', '2099-01-01T00:00:00Z')", USER);
    sql("INSERT INTO identity_auth_identities (id, user_id, provider, subject) VALUES ('i1', ?, 'email', 'a@x.test')", USER);
    sql("INSERT INTO identity_security_events (id, event_type, outcome, user_id) VALUES ('e1', 'login', 'success', ?)", USER);
    sql(
      "INSERT INTO identity_profile_photos (user_id, content_type, data, size, version, updated_at) VALUES (?, 'image/webp', x'00', 1, 'v1', '2026-01-01T00:00:00Z')",
      USER,
    );
    const deleted = await createIdentityAccountRepository(createSqlExecutor(h.database.binding)).deleteAccount(USER);
    expect(deleted).toEqual({ account: 1, mail: 0, sessions: 1, signInHistory: 1 });
    for (const table of ["identity_users", "identity_sessions", "identity_login_challenges", "identity_auth_identities", "identity_security_events", "identity_profile_photos"]) {
      expect(h.database.count(table)).toBe(0);
    }
  });
});

describe("LN-4: retention", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
  });
  afterEach(() => h.close());

  const sql = (text: string, ...params: unknown[]) => h.database.db.prepare(text).run(...(params as never[]));
  const now = new Date("2026-12-11T12:00:00.000Z");
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
  const U = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  it("deletes what is past its time and keeps what is not, table by table", async () => {
    sql("INSERT INTO identity_users (id, email, email_lower) VALUES (?, 'u@x.test', 'u@x.test')", U);
    // Sign-in codes: expired 2 days ago (goes), 1 hour ago (stays).
    sql("INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at) VALUES ('old', ?, 'email_code', 'h', ?)", U, daysAgo(2));
    sql("INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at) VALUES ('new', ?, 'email_code', 'h', ?)", U, daysAgo(1 / 24));
    // Sessions: expired 31 days ago (goes), signed out 31 days ago (goes), live (stays).
    sql("INSERT INTO identity_sessions (id, user_id, token_hash, expires_at) VALUES ('expired', ?, 't1', ?)", U, daysAgo(31));
    sql("INSERT INTO identity_sessions (id, user_id, token_hash, expires_at, revoked_at) VALUES ('out', ?, 't2', '2099-01-01T00:00:00Z', ?)", U, daysAgo(31));
    sql("INSERT INTO identity_sessions (id, user_id, token_hash, expires_at) VALUES ('live', ?, 't3', '2099-01-01T00:00:00Z')", U);
    // Sign-in history: 91 days (goes), 10 days (stays).
    sql("INSERT INTO identity_security_events (id, event_type, outcome, user_id, occurred_at) VALUES ('h-old', 'login', 'success', ?, ?)", U, daysAgo(91));
    sql("INSERT INTO identity_security_events (id, event_type, outcome, user_id, occurred_at) VALUES ('h-new', 'login', 'success', ?, ?)", U, daysAgo(10));
    // Invitations: accepted 100 days ago (goes); pending, sent 100 days ago, still valid (stays).
    sql(
      "INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, status, invited_by, expires_at, created_at) VALUES ('acc', ?, 'x', 'x', 'builder', 'h', 'accepted', ?, ?, ?)",
      ORG_A,
      ALICE,
      daysAgo(93),
      daysAgo(100),
    );
    sql(
      "INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, status, invited_by, expires_at, created_at) VALUES ('pend', ?, 'y', 'y', 'builder', 'h2', 'pending', ?, '2099-01-01T00:00:00Z', ?)",
      ORG_A,
      ALICE,
      daysAgo(100),
    );

    const deleted = await applyRetention(createSqlExecutor(h.database.binding), now);
    expect(deleted).toMatchObject({
      identity_login_challenges: 1,
      identity_sessions: 2,
      identity_security_events: 1,
      membership_organization_invitations: 1,
    });
    expect(h.database.db.prepare("SELECT id FROM identity_login_challenges").all()).toEqual([{ id: "new" }]);
    expect(h.database.db.prepare("SELECT id FROM identity_sessions").all()).toEqual([{ id: "live" }]);
    expect(h.database.db.prepare("SELECT id FROM identity_security_events").all()).toEqual([{ id: "h-new" }]);
    expect(h.database.db.prepare("SELECT id FROM membership_organization_invitations").all()).toEqual([{ id: "pend" }]);
    // A second run finds nothing more.
    expect(await applyRetention(createSqlExecutor(h.database.binding), now)).toEqual({});
  });

  it("works through a large backlog in bounded batches", async () => {
    sql("INSERT INTO identity_users (id, email, email_lower) VALUES (?, 'u@x.test', 'u@x.test')", U);
    for (let i = 0; i < 25; i++) {
      sql("INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at) VALUES (?, ?, 'email_code', 'h', ?)", `c${i}`, U, daysAgo(5));
    }
    const executor = createSqlExecutor(h.database.binding);
    expect(await applyRetention(executor, now, { batchSize: 10, maxBatches: 2 })).toMatchObject({ identity_login_challenges: 20 });
    expect(await applyRetention(executor, now, { batchSize: 10, maxBatches: 2 })).toMatchObject({ identity_login_challenges: 5 });
  });

  it("every rule's SQL runs against the real schema", async () => {
    // An empty database: each rule must at least parse and name real columns.
    await expect(applyRetention(createSqlExecutor(h.database.binding), now)).resolves.toEqual({});
  });

  it("the retention document lists every rule, and every table the migrations create", () => {
    const doc = readFileSync(resolve(REPO_ROOT, "specs/epics/up-launch/retention.md"), "utf8");
    for (const rule of RETENTION_RULES) expect(doc).toContain(`\`${rule.table}\``);
    const tables = h.database.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'")
      .all() as Array<{ name: string }>;
    const missing = tables.map((t) => t.name).filter((name) => !doc.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });
});
