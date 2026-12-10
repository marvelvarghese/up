/**
 * The database side of up-messenger UP-6, against a REAL SQLite engine:
 * migration 220 (the free plan's limits on workspaces that already exist),
 * migration 210 (the index behind "my invitations"), and the batched user
 * lookup the directory resolves names with.
 */

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createIdentityRepository } from "@saas/db/identity";
import { createMembershipRepository } from "@saas/db/membership";
import { asUuid } from "@saas/db";
import { D1ApiAdapter } from "@saas/db/runner";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");
const LIMITS = "220_billing_messenger_plan_limits";

function apply(db: DatabaseSync, dir: string): void {
  const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
  for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
}

function migrated(upTo?: string): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dirs = readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
  for (const dir of dirs) {
    if (upTo && dir >= upTo) break;
    apply(db, dir);
  }
  return db;
}

/** A D1 binding that, like D1, refuses more than 100 bound parameters. */
function d1Over(db: DatabaseSync, seen: string[] = []): D1Binding {
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          if (values.length > 100) throw new Error("D1_ERROR: too many SQL variables");
          bound = values;
          return statement;
        },
        all<T>() {
          seen.push(query);
          return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
        },
      };
      return statement;
    },
  } as unknown as D1Binding;
}

describe("migration 220: the free plan's limits on existing workspaces", () => {
  let db: DatabaseSync;

  // Entitlement rows as the baseline's plan assignment wrote them.
  function seed(): void {
    db.exec(`INSERT INTO billing_plans (id, code, name) VALUES ('plan_free', 'free', 'Free'), ('plan_pro', 'pro', 'Pro')`);
    db.exec(`INSERT INTO billing_subscriptions (id, org_id, billing_customer_id, plan_id) VALUES
      ('sub_free', 'org_free', 'cus_1', 'plan_free'),
      ('sub_pro',  'org_pro',  'cus_2', 'plan_pro'),
      ('sub_ovr',  'org_ovr',  'cus_3', 'plan_free')`);
    const row = (id: string, org: string, sub: string | null, key: string, type: string, enabled: number, limit: number | null, source = "plan") =>
      db
        .prepare(
          `INSERT INTO billing_entitlements (id, org_id, subscription_id, entitlement_key, value_type, enabled, limit_value, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
        )
        .run(id, org, sub, key, type, enabled, limit, source);
    // A free-plan workspace, as bootstrapped before this change.
    row("e1", "org_free", "sub_free", "limit.members", "quantity", 1, 5);
    row("e2", "org_free", "sub_free", "limit.organizations", "quantity", 1, 1);
    row("e3", "org_free", "sub_free", "feature.multi_org", "boolean", 0, null);
    row("e4", "org_free", "sub_free", "limit.projects", "quantity", 1, 3);
    // A workspace on another plan: not this migration's business.
    row("p1", "org_pro", "sub_pro", "limit.members", "quantity", 1, 20);
    row("p2", "org_pro", "sub_pro", "limit.organizations", "quantity", 1, 1);
    row("p3", "org_pro", "sub_pro", "feature.multi_org", "boolean", 0, null);
    // A free-plan workspace with manual overrides, lower and higher, and an unlimited row.
    row("o1", "org_ovr", "sub_ovr", "limit.members", "quantity", 1, 3, "override");
    row("o2", "org_ovr", "sub_ovr", "limit.organizations", "quantity", 1, 50);
    row("o3", "org_ovr", "sub_ovr", "feature.multi_org", "boolean", 0, null, "override");
    // A row with no subscription behind it.
    row("n1", "org_none", null, "limit.members", "quantity", 1, 5);
  }

  const read = () =>
    Object.fromEntries(
      (db.prepare("SELECT id, enabled, limit_value, updated_at FROM billing_entitlements").all() as {
        id: string;
        enabled: number;
        limit_value: number | null;
        updated_at: string;
      }[]).map((r) => [r.id, r]),
    );

  beforeEach(() => {
    db = migrated(LIMITS);
    seed();
  });
  afterEach(() => db.close());

  it("raises a free-plan workspace to 100 members, 5 workspaces, multi-organization on", () => {
    apply(db, LIMITS);
    const rows = read();
    expect(rows.e1!.limit_value).toBe(100);
    expect(rows.e2!.limit_value).toBe(5);
    expect(rows.e3!.enabled).toBe(1);
    expect(rows.e1!.updated_at).not.toBe("2026-01-01T00:00:00.000Z");
    // Other keys of the same workspace are not touched.
    expect(rows.e4).toMatchObject({ limit_value: 3, updated_at: "2026-01-01T00:00:00.000Z" });
  });

  it("leaves other plans, manual overrides, higher values and unowned rows alone", () => {
    const before = read();
    apply(db, LIMITS);
    const after = read();
    for (const id of ["p1", "p2", "p3", "o1", "o2", "o3", "n1"]) expect([id, after[id]]).toEqual([id, before[id]]);
  });

  it("changes nothing the second time", () => {
    apply(db, LIMITS);
    const once = read();
    apply(db, LIMITS);
    expect(read()).toEqual(once);
  });
});

describe("migration 210: invitations by email", () => {
  it("serves the lookup behind GET /v1/invitations/mine with an index, not a scan", () => {
    const db = migrated();
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM membership_organization_invitations i WHERE i.email_lower = ? AND i.status = 'pending'`,
      )
      .all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toContain("org_invitations_email_status_idx");
    db.close();
  });
});

describe("getUsersByIds", () => {
  it("answers 250 users in ONE statement with ONE bound parameter", async () => {
    const db = migrated();
    const seen: string[] = [];
    const repo = createIdentityRepository(createSqlExecutor(d1Over(db, seen)));
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      ids.push(id);
      db.prepare("INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, ?, ?, ?)").run(
        id, `u${i}@up.test`, `u${i}@up.test`, i % 2 ? `User ${i}` : null,
      );
    }
    seen.length = 0;
    const result = await repo.getUsersByIds([...ids, "11111111-1111-4111-8111-111111111111"]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(250);
      expect(result.value.find((u) => u.id === ids[1])!.displayName).toBe("User 1");
      expect(result.value.find((u) => u.id === ids[0])!.displayName).toBeNull();
    }
    expect(seen).toHaveLength(1);
    expect((seen[0]!.match(/\?/g) ?? []).length).toBe(1);

    seen.length = 0;
    expect(await repo.getUsersByIds([])).toEqual({ ok: true, value: [] });
    expect(seen).toHaveLength(0);
    db.close();
  });
});

describe("listOrganizationsOwnedBySubject", () => {
  it("counts the workspaces a subject owns, not the ones they were invited into", async () => {
    const db = migrated();
    const repo = createMembershipRepository(createSqlExecutor(d1Over(db)));
    const org = (n: number) => asUuid(`00000000-0000-4000-8000-00000000000${n}`);
    const add = (n: number, role: string, memberStatus = "active", revoked: string | null = null) => {
      db.prepare("INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, ?, ?, ?)").run(org(n), `Org ${n}`, `org-${n}`, `org-${n}`);
      db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, status) VALUES (?, ?, 'usr_me', ?)").run(`m${n}`, org(n), memberStatus);
      db.prepare(
        "INSERT INTO membership_role_assignments (id, org_id, subject_id, role, scope_kind, revoked_at) VALUES (?, ?, 'usr_me', ?, 'organization', ?)",
      ).run(`r${n}`, org(n), role, revoked);
    };
    add(1, "owner");
    add(2, "viewer");
    add(3, "admin");
    add(4, "owner", "removed", "2026-01-01T00:00:00.000Z"); // left it
    add(5, "owner");
    const owned = await repo.listOrganizationsOwnedBySubject("usr_me");
    const all = await repo.listOrganizationsForSubject("usr_me");
    expect(owned.ok && owned.value.map((o) => o.name).sort()).toEqual(["Org 1", "Org 5"]);
    expect(all.ok && all.value).toHaveLength(4);
    db.close();
  });
});
