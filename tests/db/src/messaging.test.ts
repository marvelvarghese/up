import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifest, BOUNDED_CONTEXTS } from "@saas/db";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createMessagingRepository, type RegisterDeviceInput } from "@saas/db/messaging";
import { D1ApiAdapter } from "@saas/db/runner";

// The messaging migration and repository, against a REAL SQLite engine. The
// statements here lean on things a stubbed executor cannot vouch for
// (json_each, an UPDATE with a correlated subquery and RETURNING, INSERT …
// SELECT … ON CONFLICT, partial indexes, CHECK constraints), so nothing in
// this suite asserts SQL text: it runs it.

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");
const MIGRATION_ID = "200_messaging_devices_prekeys";

// A D1 binding over SQLite. D1 runs one statement, or one batch, at a time:
// a batch is one implicit transaction that nothing else interleaves with. So
// the batch here runs its statements synchronously inside BEGIN/COMMIT, which
// keeps two batches issued in the same tick from nesting transactions.
function d1Over(db: DatabaseSync): D1Binding {
  interface Prepared {
    bind(...values: unknown[]): Prepared;
    all<T>(): Promise<{ results: T[]; success: boolean }>;
    runSync(): { results: unknown[]; success: boolean };
  }
  function prepare(query: string): Prepared {
    let bound: unknown[] = [];
    const statement: Prepared = {
      bind(...values: unknown[]) {
        bound = values;
        return statement;
      },
      runSync() {
        return { results: db.prepare(query).all(...(bound as never[])) as unknown[], success: true };
      },
      all<T>() {
        return Promise.resolve(statement.runSync() as { results: T[]; success: boolean });
      },
    };
    return statement;
  }
  return {
    prepare,
    batch(statements: Prepared[]) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.runSync());
        db.exec("COMMIT");
        return Promise.resolve(results);
      } catch (err) {
        db.exec("ROLLBACK");
        return Promise.reject(err);
      }
    },
  } as unknown as D1Binding;
}

function migratedDatabase(): DatabaseSync {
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

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "usr_alice";
const OTHER_USER = "usr_bob";
const NOW = new Date("2026-12-10T10:00:00.000Z");

let nextDevice = 0;
function deviceId(): string {
  nextDevice += 1;
  return `00000000-0000-4000-8000-${String(nextDevice).padStart(12, "0")}`;
}

function registerInput(overrides: Partial<RegisterDeviceInput> = {}): RegisterDeviceInput {
  return {
    id: deviceId(),
    orgId: ORG,
    userId: USER,
    registrationId: 42,
    identityKey: "identity-1",
    name: "Laptop",
    signedPreKey: { keyId: 1, publicKey: "spk-1", signature: "sig-spk-1" },
    kyberLastResortPreKey: { keyId: 1, publicKey: "klr-1", signature: "sig-klr-1" },
    oneTimePreKeys: [1, 2, 3].map((keyId) => ({ keyId, publicKey: `otk-${keyId}` })),
    kyberOneTimePreKeys: [1, 2, 3].map((keyId) => ({ keyId, publicKey: `kotk-${keyId}`, signature: `sig-kotk-${keyId}` })),
    replaceIdentity: false,
    maxActiveDevices: 10,
    now: NOW,
    ...overrides,
  };
}

describe("messaging migration", () => {
  const entry = manifest.migrations.find((m) => m.id === MIGRATION_ID)!;
  const sql = readFileSync(resolve(MIGRATIONS_ROOT, `${MIGRATION_ID}/up.sql`), "utf-8");

  it("registers 'messaging' as a bounded context", () => {
    expect(BOUNDED_CONTEXTS).toContain("messaging");
    expect(entry.context).toBe("messaging");
  });

  it("is in the manifest with a checksum that matches the file, followed by the later messaging migrations", () => {
    // The messaging migrations, in order. Other contexts' migrations follow
    // them in the manifest (210 and 220, UP-6) and are not this suite's.
    const ids = manifest.migrations.filter((m) => m.context === "messaging").map((m) => m.id);
    expect(ids.slice(ids.indexOf(MIGRATION_ID))).toEqual([
      MIGRATION_ID,
      "201_messaging_conversations",
      "202_messaging_device_numbers",
      "231_messaging_status_items",
      "240_messaging_device_links",
      "250_messaging_push_subscriptions",
      "260_messaging_mesh_credentials",
      "270_messaging_mesh_sign_keys",
      "280_messaging_native_push",
      "341_messaging_attachment_index",
      "370_messaging_conversation_mutes",
      "380_messaging_conversation_invites",
      "390_messaging_blocks",
      "391_messaging_reports",
      "400_messaging_native_push_voip",
    ]);
    for (const id of ids.slice(ids.indexOf(MIGRATION_ID))) {
      const m = manifest.migrations.find((x) => x.id === id)!;
      expect(m.context).toBe("messaging");
      expect([id, m.checksum]).toEqual([
        id,
        createHash("sha256").update(readFileSync(resolve(MIGRATIONS_ROOT, m.path))).digest("hex"),
      ]);
    }
  });

  it("namespaces its tables to the messaging context and is idempotent", () => {
    const creates = sql.match(/^CREATE (TABLE|INDEX|UNIQUE INDEX)/gm) ?? [];
    const guarded = sql.match(/^CREATE (?:TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS/gm) ?? [];
    expect(creates.length).toBe(5);
    expect(guarded.length).toBe(creates.length);
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS messaging_devices");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS messaging_prekeys");
  });

  it("holds no column for anything private", () => {
    const db = migratedDatabase();
    const columns = ["messaging_devices", "messaging_prekeys"].flatMap((table) =>
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => `${table}.${c.name}`),
    );
    expect(columns.sort()).toEqual([
      "messaging_devices.created_at",
      "messaging_devices.device_number",
      "messaging_devices.id",
      "messaging_devices.identity_key",
      "messaging_devices.last_seen_at",
      "messaging_devices.name",
      "messaging_devices.org_id",
      "messaging_devices.registration_id",
      "messaging_devices.revoked_at",
      "messaging_devices.user_id",
      "messaging_prekeys.consumed_at",
      "messaging_prekeys.created_at",
      "messaging_prekeys.device_id",
      "messaging_prekeys.key_id",
      "messaging_prekeys.kind",
      "messaging_prekeys.public_key",
      "messaging_prekeys.signature",
    ]);
    db.close();
  });

  describe("constraints the engine enforces", () => {
    let db: DatabaseSync;

    beforeEach(() => {
      db = migratedDatabase();
      db.exec(
        `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name)
         VALUES ('d1', 'o1', 'u1', 1, 'ik', 'Laptop')`,
      );
    });

    afterEach(() => db.close());

    const insertKey = (kind: string, keyId: number, signature: string | null, consumedAt: string | null = null) =>
      db
        .prepare(
          "INSERT INTO messaging_prekeys (device_id, kind, key_id, public_key, signature, consumed_at) VALUES ('d1', ?, ?, 'pk', ?, ?)",
        )
        .run(kind, keyId, signature, consumedAt);

    it("refuses a registration id outside 1..16380 and an empty or over-long name", () => {
      const insert = (registrationId: number, name: string) =>
        db
          .prepare(
            "INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, device_number) VALUES (?, 'o1', 'u1', ?, 'ik', ?, ?)",
          )
          .run(`d-${registrationId}-${name.length}`, registrationId, name, 100 + name.length);
      expect(() => insert(0, "x")).toThrow(/CHECK constraint failed/);
      expect(() => insert(16381, "x")).toThrow(/CHECK constraint failed/);
      expect(() => insert(5, "")).toThrow(/CHECK constraint failed/);
      expect(() => insert(5, "n".repeat(65))).toThrow(/CHECK constraint failed/);
      expect(() => insert(16380, "n".repeat(64))).not.toThrow();
    });

    it("refuses an unknown kind, a key id out of range, and a repeated (device, kind, key id)", () => {
      expect(() => insertKey("mystery", 1, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("one_time", 0, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("one_time", 2147483648, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("one_time", 1, null)).not.toThrow();
      expect(() => insertKey("one_time", 1, null)).toThrow(/UNIQUE constraint failed|PRIMARY KEY/);
      // The same id under another kind is a different key.
      expect(() => insertKey("kyber_one_time", 1, "sig")).not.toThrow();
    });

    it("requires a signature on every kind but the EC one-time key, and forbids it there", () => {
      expect(() => insertKey("signed", 1, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("kyber_last_resort", 1, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("kyber_one_time", 1, null)).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("one_time", 1, "sig")).toThrow(/CHECK constraint failed/);
    });

    it("lets only one-time kinds be consumed", () => {
      expect(() => insertKey("signed", 1, "sig", NOW.toISOString())).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("kyber_last_resort", 1, "sig", NOW.toISOString())).toThrow(/CHECK constraint failed/);
      expect(() => insertKey("one_time", 1, null, NOW.toISOString())).not.toThrow();
    });

    it("refuses a prekey for a device that does not exist", () => {
      expect(() =>
        db
          .prepare("INSERT INTO messaging_prekeys (device_id, kind, key_id, public_key) VALUES ('ghost', 'one_time', 1, 'pk')")
          .run(),
      ).toThrow(/FOREIGN KEY constraint failed/);
    });
  });
});

describe("messaging repository against a real SQLite engine", () => {
  let db: DatabaseSync;
  let repo: ReturnType<typeof createMessagingRepository>;

  const count = (table: string, where = "1=1") =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;

  beforeEach(() => {
    db = migratedDatabase();
    repo = createMessagingRepository(createSqlExecutor(d1Over(db)));
  });

  afterEach(() => db.close());

  it("registers a device with all its keys in one batch", async () => {
    const input = registerInput();
    const result = await repo.registerDevice(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.device).toMatchObject({
      id: input.id,
      orgId: ORG,
      userId: USER,
      registrationId: 42,
      identityKey: "identity-1",
      name: "Laptop",
      revokedAt: null,
    });
    expect(result.value.device.createdAt.toISOString()).toBe(NOW.toISOString());
    expect(result.value.revokedDeviceIds).toEqual([]);
    expect(result.value.prekeys).toEqual({ oneTime: 3, kyberOneTime: 3 });
    expect(count("messaging_prekeys")).toBe(8);
  });

  it("stores more keys than fit one insert statement", async () => {
    // 2 + 200 + 200 rows: eleven json_each statements of at most 40 rows.
    const result = await repo.registerDevice(
      registerInput({
        oneTimePreKeys: Array.from({ length: 200 }, (_, i) => ({ keyId: i + 1, publicKey: `otk-${i + 1}` })),
        kyberOneTimePreKeys: Array.from({ length: 200 }, (_, i) => ({
          keyId: i + 1,
          publicKey: `kotk-${i + 1}`,
          signature: `sig-${i + 1}`,
        })),
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.prekeys).toEqual({ oneTime: 200, kyberOneTime: 200 });
    expect(count("messaging_prekeys")).toBe(402);
  });

  it("refuses a different identity key while the member has an active device, leaving no rows", async () => {
    expect((await repo.registerDevice(registerInput())).ok).toBe(true);
    const refused = await repo.registerDevice(registerInput({ identityKey: "identity-2" }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.kind).toBe("identity_key_mismatch");
    expect(count("messaging_devices")).toBe(1);
    expect(count("messaging_prekeys")).toBe(8);
  });

  it("scopes the identity rule to the member and the workspace", async () => {
    expect((await repo.registerDevice(registerInput())).ok).toBe(true);
    expect((await repo.registerDevice(registerInput({ userId: OTHER_USER, identityKey: "identity-2" }))).ok).toBe(true);
    expect((await repo.registerDevice(registerInput({ orgId: OTHER_ORG, identityKey: "identity-3" }))).ok).toBe(true);
  });

  it("replaceIdentity revokes the member's other devices in the same batch", async () => {
    const first = registerInput();
    const second = registerInput({ name: "Phone" });
    const others = registerInput({ userId: OTHER_USER, identityKey: "identity-9" });
    for (const input of [first, second, others]) expect((await repo.registerDevice(input)).ok).toBe(true);

    const later = new Date("2026-12-11T00:00:00.000Z");
    const replaced = await repo.registerDevice(
      registerInput({ identityKey: "identity-2", replaceIdentity: true, now: later }),
    );
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect([...replaced.value.revokedDeviceIds].sort()).toEqual([first.id, second.id].sort());
    expect(count("messaging_devices", `user_id = '${USER}' AND revoked_at IS NULL`)).toBe(1);
    expect(count("messaging_devices", `user_id = '${USER}' AND revoked_at = '${later.toISOString()}'`)).toBe(2);
    expect(count("messaging_prekeys", `device_id IN ('${first.id}', '${second.id}')`)).toBe(0);
    expect(count("messaging_prekeys", `device_id = '${others.id}'`)).toBe(8);
  });

  it("refuses a device past the limit", async () => {
    expect((await repo.registerDevice(registerInput({ maxActiveDevices: 2 }))).ok).toBe(true);
    expect((await repo.registerDevice(registerInput({ maxActiveDevices: 2 }))).ok).toBe(true);
    const third = await repo.registerDevice(registerInput({ maxActiveDevices: 2 }));
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error.kind).toBe("device_limit_reached");
    expect(count("messaging_devices")).toBe(2);
    expect(count("messaging_prekeys")).toBe(16);
  });

  it("rolls the whole registration back when a key id repeats", async () => {
    const result = await repo.registerDevice(
      registerInput({ oneTimePreKeys: [{ keyId: 5, publicKey: "a" }, { keyId: 5, publicKey: "b" }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("prekey_conflict");
    expect(count("messaging_devices")).toBe(0);
    expect(count("messaging_prekeys")).toBe(0);
  });

  it("lists a member's active devices, oldest first", async () => {
    const a = registerInput({ now: new Date("2026-12-10T10:00:00.000Z") });
    const b = registerInput({ now: new Date("2026-12-10T09:00:00.000Z"), name: "Older" });
    const c = registerInput({ userId: OTHER_USER, identityKey: "x" });
    for (const input of [a, b, c]) await repo.registerDevice(input);
    await repo.revokeDevice(ORG, USER, a.id, NOW);

    const listed = await repo.listActiveDevices(ORG, USER);
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.value.map((d) => d.id)).toEqual([b.id]);
    const both = registerInput({ now: new Date("2026-12-10T11:00:00.000Z") });
    await repo.registerDevice(both);
    const again = await repo.listActiveDevices(ORG, USER);
    if (again.ok) expect(again.value.map((d) => d.id)).toEqual([b.id, both.id]);
  });

  it("revokes only for the owner in the right workspace, keeps the first timestamp, and drops the keys", async () => {
    const input = registerInput();
    await repo.registerDevice(input);

    expect((await repo.revokeDevice(ORG, OTHER_USER, input.id, NOW)).ok).toBe(false);
    expect((await repo.revokeDevice(OTHER_ORG, USER, input.id, NOW)).ok).toBe(false);
    expect(count("messaging_devices", "revoked_at IS NULL")).toBe(1);

    const first = await repo.revokeDevice(ORG, USER, input.id, NOW);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.value.newlyRevoked).toBe(true);
      expect(first.value.device.revokedAt?.toISOString()).toBe(NOW.toISOString());
    }
    expect(count("messaging_prekeys")).toBe(0);

    const again = await repo.revokeDevice(ORG, USER, input.id, new Date("2027-01-01T00:00:00.000Z"));
    expect(again.ok).toBe(true);
    if (again.ok) {
      expect(again.value.newlyRevoked).toBe(false);
      expect(again.value.device.revokedAt?.toISOString()).toBe(NOW.toISOString());
    }
  });

  it("replenishes for the owner only, and touches last_seen_at", async () => {
    const input = registerInput();
    await repo.registerDevice(input);
    const later = new Date("2026-12-12T00:00:00.000Z");
    const more = {
      orgId: ORG,
      userId: USER,
      deviceId: input.id,
      oneTimePreKeys: [{ keyId: 10, publicKey: "otk-10" }],
      kyberOneTimePreKeys: [{ keyId: 10, publicKey: "kotk-10", signature: "sig-10" }],
      now: later,
    };

    const stranger = await repo.replenishPreKeys({ ...more, userId: OTHER_USER });
    expect(stranger.ok).toBe(false);
    if (!stranger.ok) expect(stranger.error.kind).toBe("not_found");
    expect(count("messaging_prekeys")).toBe(8);

    const ok = await repo.replenishPreKeys(more);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toEqual({ oneTime: 4, kyberOneTime: 4 });
    const row = db.prepare("SELECT last_seen_at FROM messaging_devices WHERE id = ?").get(input.id) as {
      last_seen_at: string;
    };
    expect(row.last_seen_at).toBe(later.toISOString());
  });

  it("rotates the singleton keys: one signed and one last-resort key at any time", async () => {
    const input = registerInput();
    await repo.registerDevice(input);
    const rotated = await repo.replenishPreKeys({
      orgId: ORG,
      userId: USER,
      deviceId: input.id,
      oneTimePreKeys: [],
      kyberOneTimePreKeys: [],
      signedPreKey: { keyId: 2, publicKey: "spk-2", signature: "sig-spk-2" },
      kyberLastResortPreKey: { keyId: 2, publicKey: "klr-2", signature: "sig-klr-2" },
      now: NOW,
    });
    expect(rotated.ok).toBe(true);
    const rows = db
      .prepare("SELECT kind, key_id, public_key FROM messaging_prekeys WHERE kind IN ('signed','kyber_last_resort') ORDER BY kind")
      .all() as Array<Record<string, unknown>>;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { kind: "kyber_last_resort", key_id: 2, public_key: "klr-2" },
      { kind: "signed", key_id: 2, public_key: "spk-2" },
    ]);

    // Re-sending the current key id overwrites it in place.
    await repo.replenishPreKeys({
      orgId: ORG,
      userId: USER,
      deviceId: input.id,
      oneTimePreKeys: [],
      kyberOneTimePreKeys: [],
      signedPreKey: { keyId: 2, publicKey: "spk-2b", signature: "sig-spk-2b" },
      now: NOW,
    });
    expect(count("messaging_prekeys", "kind = 'signed'")).toBe(1);
    expect(count("messaging_prekeys", "kind = 'signed' AND public_key = 'spk-2b'")).toBe(1);
  });

  it("rolls a replenish back entirely when one key id was already used", async () => {
    const input = registerInput();
    await repo.registerDevice(input);
    const result = await repo.replenishPreKeys({
      orgId: ORG,
      userId: USER,
      deviceId: input.id,
      oneTimePreKeys: [{ keyId: 50, publicKey: "new" }, { keyId: 2, publicKey: "clash" }],
      kyberOneTimePreKeys: [],
      signedPreKey: { keyId: 2, publicKey: "spk-2", signature: "sig-spk-2" },
      now: new Date("2026-12-12T00:00:00.000Z"),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("prekey_conflict");
    expect(count("messaging_prekeys")).toBe(8);
    expect(count("messaging_prekeys", "kind = 'signed' AND key_id = 1")).toBe(1);
    // last_seen_at was part of the batch too.
    expect(count("messaging_devices", `last_seen_at = '${NOW.toISOString()}'`)).toBe(1);
  });

  it("counts available keys for the owner, and nothing for anyone else or a revoked device", async () => {
    const input = registerInput();
    await repo.registerDevice(input);
    const mine = await repo.countAvailablePreKeys(ORG, USER, input.id);
    expect(mine.ok && mine.value).toEqual({ oneTime: 3, kyberOneTime: 3 });
    expect((await repo.countAvailablePreKeys(ORG, OTHER_USER, input.id)).ok).toBe(false);
    expect((await repo.countAvailablePreKeys(OTHER_ORG, USER, input.id)).ok).toBe(false);
    await repo.revokeDevice(ORG, USER, input.id, NOW);
    expect((await repo.countAvailablePreKeys(ORG, USER, input.id)).ok).toBe(false);
  });

  it("consumes one key of each kind per active device, oldest first, then falls back", async () => {
    const laptop = registerInput();
    const phone = registerInput({
      name: "Phone",
      now: new Date("2026-12-10T11:00:00.000Z"),
      oneTimePreKeys: [{ keyId: 7, publicKey: "phone-otk-7" }],
      kyberOneTimePreKeys: [],
    });
    const stranger = registerInput({ userId: OTHER_USER, identityKey: "identity-9" });
    for (const input of [laptop, phone, stranger]) await repo.registerDevice(input);

    const first = await repo.consumePreKeyBundles(ORG, USER, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.devices.map((d) => d.id)).toEqual([laptop.id, phone.id]);
    const [l, p] = first.value.bundles;
    expect(l!.oneTimePreKey).toEqual({ keyId: 1, publicKey: "otk-1" });
    expect(l!.kyberOneTimePreKey).toEqual({ keyId: 1, publicKey: "kotk-1", signature: "sig-kotk-1" });
    expect(l!.signedPreKey).toEqual({ keyId: 1, publicKey: "spk-1", signature: "sig-spk-1" });
    expect(l!.kyberLastResortPreKey).toEqual({ keyId: 1, publicKey: "klr-1", signature: "sig-klr-1" });
    expect(p!.oneTimePreKey).toEqual({ keyId: 7, publicKey: "phone-otk-7" });
    expect(p!.kyberOneTimePreKey).toBeNull();
    expect(p!.kyberLastResortPreKey).not.toBeNull();

    // Three keys consumed (two for the laptop, one for the phone); none of the stranger's.
    expect(count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(3);
    expect(count("messaging_prekeys", `device_id = '${stranger.id}' AND consumed_at IS NOT NULL`)).toBe(0);

    const second = await repo.consumePreKeyBundles(ORG, USER, NOW);
    if (!second.ok) return;
    expect(second.value.bundles[0]!.oneTimePreKey?.keyId).toBe(2);
    expect(second.value.bundles[1]!.oneTimePreKey).toBeNull();

    await repo.consumePreKeyBundles(ORG, USER, NOW);
    const drained = await repo.consumePreKeyBundles(ORG, USER, NOW);
    if (!drained.ok) return;
    expect(drained.value.bundles[0]!.oneTimePreKey).toBeNull();
    expect(drained.value.bundles[0]!.kyberOneTimePreKey).toBeNull();
    expect(drained.value.bundles[0]!.kyberLastResortPreKey?.publicKey).toBe("klr-1");
  });

  it("returns no devices and consumes nothing for a member of another workspace", async () => {
    await repo.registerDevice(registerInput());
    const result = await repo.consumePreKeyBundles(OTHER_ORG, USER, NOW);
    expect(result.ok && result.value).toEqual({ devices: [], bundles: [] });
    expect(count("messaging_prekeys", "consumed_at IS NOT NULL")).toBe(0);
  });

  it("never returns a one-time key twice across fifty fetches issued at once", async () => {
    const input = registerInput({
      oneTimePreKeys: Array.from({ length: 30 }, (_, i) => ({ keyId: i + 1, publicKey: `otk-${i + 1}` })),
      kyberOneTimePreKeys: Array.from({ length: 20 }, (_, i) => ({
        keyId: i + 1,
        publicKey: `kotk-${i + 1}`,
        signature: `sig-${i + 1}`,
      })),
    });
    await repo.registerDevice(input);

    const results = await Promise.all(Array.from({ length: 50 }, () => repo.consumePreKeyBundles(ORG, USER, NOW)));
    const ec: number[] = [];
    const kyber: number[] = [];
    let lastResort = 0;
    for (const result of results) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const bundle = result.value.bundles[0]!;
      if (bundle.oneTimePreKey) ec.push(bundle.oneTimePreKey.keyId);
      if (bundle.kyberOneTimePreKey) kyber.push(bundle.kyberOneTimePreKey.keyId);
      else lastResort += 1;
    }
    expect(ec).toHaveLength(30);
    expect(new Set(ec).size).toBe(30);
    expect(kyber).toHaveLength(20);
    expect(new Set(kyber).size).toBe(20);
    expect(lastResort).toBe(30);
  });
});

describe("messaging migration 201: conversations", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = migratedDatabase();
  });

  afterEach(() => db.close());

  const columns = (table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

  it("has exactly the columns the design gives a conversation: no title, no message, no counter", () => {
    expect(columns("messaging_conversations")).toEqual(["id", "org_id", "kind", "created_by", "created_at"]);
    expect(columns("messaging_conversation_members")).toEqual([
      "conversation_id",
      "user_id",
      "role",
      "joined_at",
      "left_at",
    ]);
  });

  it("creates no table that could hold an envelope: those live in the Mailbox Durable Objects (Status items are ciphertext with their own table, 231)", () => {
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'messaging_%' ORDER BY name").all() as Array<{
        name: string;
      }>
    ).map((t) => t.name);
    // 341's two tables say who uploaded which attachment and how far a
    // backfill has got: an id and an owner, never content.
    // 391's messaging_reports is the one table here with readable text: what a
    // reporter chose to send the owners (up-safety SF-2). No envelope goes in it.
    expect(tables).toEqual([
      "messaging_attachment_backfill",
      "messaging_attachments",
      "messaging_blocks",
      "messaging_conversation_invites",
      "messaging_conversation_members",
      "messaging_conversation_mutes",
      "messaging_conversations",
      "messaging_device_links",
      "messaging_devices",
      "messaging_mesh_credentials",
      "messaging_native_push",
      "messaging_prekeys",
      "messaging_push_subscriptions",
      "messaging_reports",
      "messaging_status_items",
    ]);
  });

  it("refuses an unknown kind or role, and a member listed twice", () => {
    const conversation = (id: string, kind: string) =>
      db.prepare("INSERT INTO messaging_conversations (id, org_id, kind, created_by) VALUES (?, 'o1', ?, 'u1')").run(id, kind);
    const member = (user: string, role: string) =>
      db.prepare("INSERT INTO messaging_conversation_members (conversation_id, user_id, role) VALUES ('c1', ?, ?)").run(user, role);

    expect(() => conversation("c0", "channel")).toThrow(/CHECK constraint failed/);
    expect(() => conversation("c1", "group")).not.toThrow();
    expect(() => conversation("c1", "direct")).toThrow(/UNIQUE constraint failed|PRIMARY KEY/);
    expect(() => member("u1", "owner")).toThrow(/CHECK constraint failed/);
    expect(() => member("u1", "admin")).not.toThrow();
    expect(() => member("u1", "member")).toThrow(/UNIQUE constraint failed|PRIMARY KEY/);
  });

  it("removes a conversation's members with it, and refuses a member of no conversation", () => {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("INSERT INTO messaging_conversations (id, org_id, kind, created_by) VALUES ('c1', 'o1', 'group', 'u1')");
    db.exec("INSERT INTO messaging_conversation_members (conversation_id, user_id, role) VALUES ('c1', 'u1', 'admin')");
    expect(() =>
      db.exec("INSERT INTO messaging_conversation_members (conversation_id, user_id, role) VALUES ('nope', 'u1', 'admin')"),
    ).toThrow(/FOREIGN KEY/);
    db.exec("DELETE FROM messaging_conversations WHERE id = 'c1'");
    expect((db.prepare("SELECT COUNT(*) AS n FROM messaging_conversation_members").get() as { n: number }).n).toBe(0);
  });
});
