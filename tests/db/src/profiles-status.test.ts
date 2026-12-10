/**
 * The database side of up-messenger UP7 (task UP-9), against a REAL SQLite
 * engine behind a D1-shaped binding that, like D1, refuses more than a
 * hundred bound parameters:
 *
 *   - migration 230: the about line and identity_profile_photos;
 *   - migration 231: messaging_status_items, and the Status repository
 *     (the cap, the device guard, expiry on every read, the sweep);
 *   - the membership batch check (listActiveMembersAmong) and the
 *     101-parameter fix in listRoleAssignmentsForSubjects.
 */

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createIdentityRepository, createProfilePhotoRepository } from "@saas/db/identity";
import { createMembershipRepository } from "@saas/db/membership";
import { createStatusRepository } from "@saas/db/messaging";
import { asUuid } from "@saas/db";
import { manifest } from "@saas/db/manifest";
import { D1ApiAdapter } from "@saas/db/runner";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dirs = readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
  for (const dir of dirs) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }
  return db;
}

/** A D1 binding that, like D1, refuses more than 100 bound parameters, and records each statement. */
function d1(db: DatabaseSync, seen: { sql: string; params: number }[] = []): D1Binding {
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          if (values.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${values.length})`);
          bound = values;
          return statement;
        },
        all<T>() {
          seen.push({ sql: query, params: bound.length });
          return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
        },
      };
      return statement;
    },
  } as unknown as D1Binding;
}

const columns = (db: DatabaseSync, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

const USER_A = "aaaaaaaa-0000-4000-8000-000000000001";
const USER_B = "bbbbbbbb-0000-4000-8000-000000000002";

function addUser(db: DatabaseSync, id: string, email: string): void {
  db.prepare("INSERT INTO identity_users (id, email, email_lower) VALUES (?, ?, ?)").run(id, email, email);
}

describe("migrations 230 and 231 are in the manifest with matching checksums", () => {
  it.each(["230_identity_profile_about_photo", "231_messaging_status_items"])("%s", (id) => {
    const m = manifest.migrations.find((x) => x.id === id)!;
    expect(m).toBeDefined();
    expect(m.checksum).toBe(createHash("sha256").update(readFileSync(resolve(MIGRATIONS_ROOT, m.path))).digest("hex"));
    expect(manifest.migrations[manifest.migrations.length - (id.startsWith("230") ? 2 : 1)]!.id).toBe(id);
  });
});

describe("migration 230: the about line and the profile photo", () => {
  it("adds about with an empty default, and a photo table that holds an image and nothing else", () => {
    const db = migrated();
    expect(columns(db, "identity_users")).toContain("about");
    expect(columns(db, "identity_profile_photos")).toEqual([
      "user_id",
      "content_type",
      "data",
      "size",
      "version",
      "updated_at",
    ]);
    addUser(db, USER_A, "a@up.test");
    expect((db.prepare("SELECT about FROM identity_users WHERE id = ?").get(USER_A) as { about: string }).about).toBe("");

    const put = (type: string, size: number) =>
      db
        .prepare("INSERT OR REPLACE INTO identity_profile_photos (user_id, content_type, data, size, version) VALUES (?, ?, 'AA==', ?, 'v')")
        .run(USER_A, type, size);
    expect(() => put("image/png", 10)).toThrow(/CHECK constraint failed/);
    expect(() => put("image/webp", 65_537)).toThrow(/CHECK constraint failed/);
    expect(() => put("image/webp", 0)).toThrow(/CHECK constraint failed/);
    expect(() => put("image/jpeg", 65_536)).not.toThrow();
    // The photo goes with the account.
    db.prepare("DELETE FROM identity_users WHERE id = ?").run(USER_A);
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_profile_photos").get() as { n: number }).n).toBe(0);
    db.close();
  });
});

describe("the profile photo repository", () => {
  it("stores, replaces, reads the version alone, and deletes; never for an account that does not exist", async () => {
    const db = migrated();
    addUser(db, USER_A, "a@up.test");
    const photos = createProfilePhotoRepository(createSqlExecutor(d1(db)));

    expect(await photos.getPhotoVersion(USER_A)).toEqual({ ok: true, value: null });
    const first = await photos.putPhoto({
      userId: USER_A, contentType: "image/webp", data: "UklGRg==", size: 4, version: "v1", updatedAt: new Date("2026-12-10T00:00:00Z"),
    });
    expect(first).toEqual({ ok: true, value: { version: "v1", updatedAt: new Date("2026-12-10T00:00:00Z") } });
    const second = await photos.putPhoto({
      userId: USER_A, contentType: "image/jpeg", data: "/9j/", size: 3, version: "v2", updatedAt: new Date("2026-12-10T01:00:00Z"),
    });
    expect(second.ok).toBe(true);
    expect((db.prepare("SELECT COUNT(*) AS n FROM identity_profile_photos").get() as { n: number }).n).toBe(1);
    expect(await photos.getPhotoVersion(USER_A)).toEqual({ ok: true, value: "v2" });
    const read = await photos.getPhoto(USER_A);
    expect(read.ok && read.value).toMatchObject({ contentType: "image/jpeg", data: "/9j/", size: 3, version: "v2" });

    const nobody = await photos.putPhoto({
      userId: USER_B, contentType: "image/jpeg", data: "/9j/", size: 3, version: "v", updatedAt: new Date(),
    });
    expect(nobody).toEqual({ ok: false, error: { kind: "not_found" } });

    expect(await photos.deletePhoto(USER_A)).toEqual({ ok: true, value: { deleted: true } });
    expect(await photos.deletePhoto(USER_A)).toEqual({ ok: true, value: { deleted: false } });
    expect(await photos.getPhoto(USER_A)).toEqual({ ok: false, error: { kind: "not_found" } });
    db.close();
  });

  it("the batch user lookup carries about and the photo's version, never its bytes, in one statement", async () => {
    const db = migrated();
    addUser(db, USER_A, "a@up.test");
    addUser(db, USER_B, "b@up.test");
    const seen: { sql: string; params: number }[] = [];
    const executor = createSqlExecutor(d1(db, seen));
    await createIdentityRepository(executor).updateUserProfile(USER_A, { about: "Out climbing", updatedAt: new Date() });
    await createProfilePhotoRepository(executor).putPhoto({
      userId: USER_A, contentType: "image/webp", data: "UklGRg==", size: 4, version: "abc", updatedAt: new Date(),
    });
    seen.length = 0;
    const result = await createIdentityRepository(executor).getUsersByIds([USER_A, USER_B]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.sql).not.toMatch(/\bdata\b/);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const a = result.value.find((u) => u.id === USER_A)!;
      const b = result.value.find((u) => u.id === USER_B)!;
      expect([a.about, a.photoVersion]).toEqual(["Out climbing", "abc"]);
      expect([b.about, b.photoVersion]).toEqual(["", null]);
      expect(Object.keys(a)).not.toContain("data");
    }
    db.close();
  });
});

// ── Status ──────────────────────────────────────────────────

const ORG = "0a0a0a0a-0000-4000-8000-00000000000a";
const OTHER_ORG = "0b0b0b0b-0000-4000-8000-00000000000b";
const ALICE = `usr_${"a11ce".padStart(32, "0")}`;
const BOB = `usr_${"b0b".padStart(32, "0")}`;
const ALICE_DEVICE = "d0000000-0000-4000-8000-0000000000a1";
const ALICE_REVOKED = "d0000000-0000-4000-8000-0000000000a2";
const BOB_DEVICE = "d0000000-0000-4000-8000-0000000000b1";

function withDevices(): DatabaseSync {
  const db = migrated();
  const device = db.prepare(
    `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, device_number, revoked_at)
     VALUES (?, ?, ?, 1, 'BQ==', 'Chrome', ?, ?)`,
  );
  device.run(ALICE_DEVICE, ORG, ALICE, 1, null);
  device.run(ALICE_REVOKED, ORG, ALICE, 2, "2026-12-01T00:00:00.000Z");
  device.run(BOB_DEVICE, ORG, BOB, 1, null);
  return db;
}

const T0 = new Date("2026-12-10T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("migration 231: Status items", () => {
  it("has the columns the design gives an item and no other: no key, no kind, no caption, no views", () => {
    const db = migrated();
    expect(columns(db, "messaging_status_items")).toEqual([
      "id",
      "org_id",
      "author_user_id",
      "author_device_id",
      "ciphertext",
      "size",
      "created_at",
      "expires_at",
    ]);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables.filter((t) => /view|seen|status/i.test(t))).toEqual(["messaging_status_items"]);
    db.close();
  });

  it("indexes (org, expires_at), (org, author) and expires_at, and the list's plan uses the first", () => {
    const db = migrated();
    const indexes = (db.prepare("PRAGMA index_list(messaging_status_items)").all() as { name: string }[]).map((i) => i.name).sort();
    expect(indexes).toEqual(
      expect.arrayContaining([
        "messaging_status_items_expires_idx",
        "messaging_status_items_org_author_idx",
        "messaging_status_items_org_expires_idx",
      ]),
    );
    const plan = db
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM messaging_status_items WHERE org_id = ? AND expires_at > ?")
      .all("o", "t") as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toMatch(/messaging_status_items_org_(expires|author)_idx/);
    db.close();
  });
});

describe("the Status repository", () => {
  const input = (over: Partial<Parameters<ReturnType<typeof createStatusRepository>["create"]>[0]> = {}) => ({
    id: crypto.randomUUID(),
    orgId: ORG,
    authorUserId: ALICE,
    authorDeviceId: ALICE_DEVICE,
    ciphertext: "AAEC",
    size: 3,
    createdAt: T0,
    expiresAt: new Date(T0.getTime() + DAY),
    maxActivePerAuthor: 30,
    ...over,
  });

  it("stores an item only from an active device of the author in that workspace", async () => {
    const db = withDevices();
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    expect((await repo.create(input())).ok).toBe(true);
    expect(await repo.create(input({ authorDeviceId: ALICE_REVOKED }))).toEqual({ ok: false, error: { kind: "device_invalid" } });
    expect(await repo.create(input({ authorDeviceId: BOB_DEVICE }))).toEqual({ ok: false, error: { kind: "device_invalid" } });
    expect(await repo.create(input({ orgId: OTHER_ORG }))).toEqual({ ok: false, error: { kind: "device_invalid" } });
    expect((db.prepare("SELECT COUNT(*) AS n FROM messaging_status_items").get() as { n: number }).n).toBe(1);
    db.close();
  });

  it("caps an author at 30 live items, counting only live ones, even when 40 posts race", async () => {
    const db = withDevices();
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    // Two expired items do not count against the cap.
    for (let i = 0; i < 2; i++) {
      expect((await repo.create(input({ createdAt: new Date(T0.getTime() - 2 * DAY), expiresAt: new Date(T0.getTime() - DAY) }))).ok).toBe(true);
    }
    const results = await Promise.all(Array.from({ length: 40 }, () => repo.create(input())));
    expect(results.filter((r) => r.ok)).toHaveLength(30);
    expect(results.filter((r) => !r.ok && r.error.kind === "limit_reached")).toHaveLength(10);
    // Bob's allowance is his own.
    expect((await repo.create(input({ authorUserId: BOB, authorDeviceId: BOB_DEVICE }))).ok).toBe(true);
    db.close();
  });

  it("never returns an expired item, from the list, the fetch or the delete", async () => {
    const db = withDevices();
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    const live = input();
    const old = input({ createdAt: new Date(T0.getTime() - DAY), expiresAt: T0 });
    await repo.create(live);
    await repo.create(old);

    const listed = await repo.listActive(ORG, T0);
    expect(listed.ok && listed.value.map((i) => i.id)).toEqual([live.id]);
    expect(await repo.getActive(ORG, old.id, T0)).toEqual({ ok: false, error: { kind: "not_found" } });
    expect(await repo.deleteByAuthor(ORG, old.id, ALICE, T0)).toEqual({ ok: false, error: { kind: "not_found" } });

    // A millisecond before expiry it is live; at expiry it is not.
    const justBefore = new Date(T0.getTime() + DAY - 1);
    expect((await repo.getActive(ORG, live.id, justBefore)).ok).toBe(true);
    expect((await repo.getActive(ORG, live.id, new Date(T0.getTime() + DAY))).ok).toBe(false);
    db.close();
  });

  it("lists newest first without the ciphertext, and is scoped to its workspace", async () => {
    const db = withDevices();
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    const a = input({ createdAt: new Date(T0.getTime() - 2 * HOUR), expiresAt: new Date(T0.getTime() + 22 * HOUR) });
    const b = input({ createdAt: new Date(T0.getTime() - HOUR), expiresAt: new Date(T0.getTime() + 23 * HOUR), authorUserId: BOB, authorDeviceId: BOB_DEVICE });
    await repo.create(a);
    await repo.create(b);
    const listed = await repo.listActive(ORG, T0);
    expect(listed.ok && listed.value.map((i) => i.id)).toEqual([b.id, a.id]);
    expect(listed.ok && Object.keys(listed.value[0]!)).not.toContain("ciphertext");
    const elsewhere = await repo.listActive(OTHER_ORG, T0);
    expect(elsewhere).toEqual({ ok: true, value: [] });
    expect(await repo.getActive(OTHER_ORG, a.id, T0)).toEqual({ ok: false, error: { kind: "not_found" } });
    db.close();
  });

  it("lets only the author delete, and says which refusal it was", async () => {
    const db = withDevices();
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    const item = input();
    await repo.create(item);
    expect(await repo.deleteByAuthor(ORG, item.id, BOB, T0)).toEqual({ ok: false, error: { kind: "not_author" } });
    expect(await repo.deleteByAuthor(OTHER_ORG, item.id, ALICE, T0)).toEqual({ ok: false, error: { kind: "not_found" } });
    expect(await repo.deleteByAuthor(ORG, item.id, ALICE, T0)).toEqual({ ok: true, value: { id: item.id } });
    expect(await repo.deleteByAuthor(ORG, item.id, ALICE, T0)).toEqual({ ok: false, error: { kind: "not_found" } });
    db.close();
  });

  it("sweeps expired rows in bounded batches, everywhere or in one workspace", async () => {
    const db = withDevices();
    db.prepare(
      `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, device_number)
       VALUES ('d0000000-0000-4000-8000-0000000000c1', ?, ?, 1, 'BQ==', 'Chrome', 1)`,
    ).run(OTHER_ORG, ALICE);
    const repo = createStatusRepository(createSqlExecutor(d1(db)));
    const expired = { createdAt: new Date(T0.getTime() - 2 * DAY), expiresAt: new Date(T0.getTime() - DAY), maxActivePerAuthor: 100 };
    for (let i = 0; i < 7; i++) await repo.create(input(expired));
    for (let i = 0; i < 3; i++) {
      await repo.create(input({ ...expired, orgId: OTHER_ORG, authorDeviceId: "d0000000-0000-4000-8000-0000000000c1" }));
    }
    const live = input();
    await repo.create(live);

    expect(await repo.deleteExpired(T0, { orgId: OTHER_ORG })).toEqual({ ok: true, value: 3 });
    expect(await repo.deleteExpired(T0, { batchSize: 2, maxBatches: 2 })).toEqual({ ok: true, value: 4 });
    expect(await repo.deleteExpired(T0, { batchSize: 2 })).toEqual({ ok: true, value: 3 });
    const left = db.prepare("SELECT id FROM messaging_status_items").all() as { id: string }[];
    expect(left.map((r) => r.id)).toEqual([live.id]);
    db.close();
  });
});

// ── Membership: the batch check and the 101-parameter fix ───

function withMembers(count: number): { db: DatabaseSync; subjects: string[] } {
  const db = migrated();
  const subjects: string[] = [];
  const member = db.prepare(
    "INSERT INTO membership_organization_members (id, org_id, subject_id, status) VALUES (?, ?, ?, ?)",
  );
  const role = db.prepare(
    "INSERT INTO membership_role_assignments (id, org_id, subject_id, role, scope_kind, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (let i = 0; i < count; i++) {
    const subject = `usr_${String(i).padStart(32, "0")}`;
    subjects.push(subject);
    member.run(crypto.randomUUID(), ORG, subject, "active");
    role.run(crypto.randomUUID(), ORG, subject, i === 0 ? "owner" : "viewer", "organization", null);
  }
  return { db, subjects };
}

describe("listActiveMembersAmong", () => {
  it("answers 150 subjects in ONE statement with TWO bound parameters, and only active members come back", async () => {
    const { db, subjects } = withMembers(150);
    // Removed: member row removed and roles revoked, as removal does.
    db.prepare("UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?").run(subjects[5]!);
    db.prepare("UPDATE membership_role_assignments SET revoked_at = '2026-12-01T00:00:00Z' WHERE subject_id = ?").run(subjects[5]!);
    // A member row with no live organization role is not active either.
    db.prepare("UPDATE membership_role_assignments SET revoked_at = '2026-12-01T00:00:00Z' WHERE subject_id = ?").run(subjects[6]!);
    // A project role rides along with an organization role.
    db.prepare(
      "INSERT INTO membership_role_assignments (id, org_id, subject_id, role, scope_kind, scope_ref) VALUES (?, ?, ?, 'project_viewer', 'project', 'p1')",
    ).run(crypto.randomUUID(), ORG, subjects[7]!);
    // A member of another workspace only.
    db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id) VALUES (?, ?, 'usr_elsewhere')").run(crypto.randomUUID(), OTHER_ORG);
    db.prepare("INSERT INTO membership_role_assignments (id, org_id, subject_id, role) VALUES (?, ?, 'usr_elsewhere', 'owner')").run(crypto.randomUUID(), OTHER_ORG);

    const seen: { sql: string; params: number }[] = [];
    const repo = createMembershipRepository(createSqlExecutor(d1(db, seen)));
    const asked = [...subjects, subjects[0]!, "usr_nobody", "usr_elsewhere"];
    const result = await repo.listActiveMembersAmong!(asUuid(ORG), asked);
    expect(seen).toEqual([{ sql: expect.any(String), params: 2 }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.size).toBe(148);
      expect(result.value.has(subjects[5]!)).toBe(false);
      expect(result.value.has(subjects[6]!)).toBe(false);
      expect(result.value.has("usr_nobody")).toBe(false);
      expect(result.value.has("usr_elsewhere")).toBe(false);
      expect(result.value.get(subjects[0]!)!.map((r) => r.role)).toEqual(["owner"]);
      expect(result.value.get(subjects[7]!)!.map((r) => r.role).sort()).toEqual(["project_viewer", "viewer"]);
    }
    db.close();
  });

  it("asks nothing for an empty list", async () => {
    const db = migrated();
    const seen: { sql: string; params: number }[] = [];
    const repo = createMembershipRepository(createSqlExecutor(d1(db, seen)));
    expect(await repo.listActiveMembersAmong!(asUuid(ORG), [])).toEqual({ ok: true, value: new Map() });
    expect(seen).toHaveLength(0);
    db.close();
  });
});

describe("listRoleAssignmentsForSubjects: a full page of 100 members (the baseline bound 101 parameters)", () => {
  it("answers 100 subjects with two bound parameters on a binding that refuses more than 100", async () => {
    const { db, subjects } = withMembers(100);
    const seen: { sql: string; params: number }[] = [];
    const repo = createMembershipRepository(createSqlExecutor(d1(db, seen)));
    const result = await repo.listRoleAssignmentsForSubjects!(asUuid(ORG), subjects);
    expect(result.ok).toBe(true);
    if (result.ok) expect([...result.value.values()].filter((roles) => roles.length === 1)).toHaveLength(100);
    expect(seen.map((s) => s.params)).toEqual([2]);
    db.close();
  });
});
