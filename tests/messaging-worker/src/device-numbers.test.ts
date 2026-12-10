import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type { ListDevicesResponse, RegisterDeviceResponse } from "@saas/contracts/messaging";
import { D1ApiAdapter } from "@saas/db/runner";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B,
  ORG_B_PUBLIC,
  REPO_ROOT,
  createHarness,
  json,
  registerDevice,
  registration,
  type Harness,
} from "./helpers";

// The device number: a member's devices in a workspace are numbered 1..127 by
// the server, and a number is never handed out twice. The client's libsignal
// address for a device is (member's subject id, device number).

interface Envelope<T> {
  data: T;
}
interface ErrorBody {
  error: { code: string; details: Record<string, unknown> };
}

const devicesPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/devices`;

async function register(h: Harness, user: string, options: Parameters<typeof registration>[0] = {}, org = ORG_A_PUBLIC) {
  const res = await h.call("POST", devicesPath(org), user, registration(options));
  return { status: res.status, body: await json<Envelope<RegisterDeviceResponse> & ErrorBody>(res) };
}

function numbers(h: Harness, user: string, org = ORG_A): number[] {
  return (
    h.database.db
      .prepare("SELECT device_number FROM messaging_devices WHERE org_id = ? AND user_id = ? ORDER BY device_number")
      .all(org, user) as Array<{ device_number: number }>
  ).map((r) => r.device_number);
}

describe("device numbers", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("numbers a member's devices 1, 2, 3 in the order they register", async () => {
    const first = await register(h, ALICE, { identity: 1 });
    const second = await register(h, ALICE, { identity: 1 });
    const third = await register(h, ALICE, { identity: 1 });
    expect([first, second, third].map((r) => r.body.data.device.deviceNumber)).toEqual([1, 2, 3]);

    const list = await json<Envelope<ListDevicesResponse>>(await h.call("GET", devicesPath(), ALICE));
    expect(list.data.devices.map((d) => d.deviceNumber)).toEqual([1, 2, 3]);
  });

  it("counts per member and per workspace", async () => {
    h.directory.add(ORG_B, ALICE, "builder");
    await register(h, ALICE, { identity: 1 });
    await register(h, ALICE, { identity: 1 });
    expect((await register(h, BOB, { identity: 2 })).body.data.device.deviceNumber).toBe(1);
    expect((await register(h, ALICE, { identity: 1 }, ORG_B_PUBLIC)).body.data.device.deviceNumber).toBe(1);
    expect((await register(h, CAROL, { identity: 3 }, ORG_B_PUBLIC)).body.data.device.deviceNumber).toBe(1);
  });

  it("never reuses the number of a revoked device", async () => {
    const one = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    expect((await h.call("DELETE", `${devicesPath()}/${one.id}`, ALICE)).status).toBe(200);

    // Number 1 is free in the sense that no active device holds it. It stays taken.
    const next = await register(h, ALICE, { identity: 1 });
    expect(next.body.data.device.deviceNumber).toBe(3);
    expect(numbers(h, ALICE)).toEqual([1, 2, 3]);
  });

  it("does not reuse numbers when an identity is replaced either", async () => {
    await register(h, ALICE, { identity: 1 });
    await register(h, ALICE, { identity: 1 });
    const replaced = await register(h, ALICE, { identity: 9, replaceIdentity: true });
    expect(replaced.status).toBe(201);
    expect(replaced.body.data.revokedDeviceIds).toHaveLength(2);
    expect(replaced.body.data.device.deviceNumber).toBe(3);
  });

  it("takes the smallest number never used, filling a gap if there is one", async () => {
    await register(h, ALICE, { identity: 1 });
    await register(h, ALICE, { identity: 1 });
    await register(h, ALICE, { identity: 1 });
    // A gap cannot arise through the API; make one, as a backfill could have.
    h.database.db.prepare("DELETE FROM messaging_devices WHERE user_id = ? AND device_number = 2").run(ALICE);
    expect((await register(h, ALICE, { identity: 1 })).body.data.device.deviceNumber).toBe(2);
    expect((await register(h, ALICE, { identity: 1 })).body.data.device.deviceNumber).toBe(4);
  });

  it("gives ten registrations racing each other ten different numbers", async () => {
    h.close();
    h = createHarness({ jitter: true });
    const results = await Promise.all(
      Array.from({ length: MESSAGING_LIMITS.maxActiveDevicesPerMember }, (_, i) =>
        register(h, ALICE, { identity: 1, name: `Racer ${i}` }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    const assigned = results.map((r) => r.body.data.device.deviceNumber).sort((a, b) => a - b);
    expect(assigned).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(numbers(h, ALICE)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("keeps numbers distinct when registrations race revocations", async () => {
    h.close();
    h = createHarness({ jitter: true });
    const seeded = await Promise.all([1, 2, 3, 4].map(() => registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 })));
    const work: Array<Promise<unknown>> = [];
    for (const device of seeded) work.push(h.call("DELETE", `${devicesPath()}/${device.id}`, ALICE));
    for (let i = 0; i < 6; i++) work.push(register(h, ALICE, { identity: 1, name: `Later ${i}` }));
    await Promise.all(work);
    const all = numbers(h, ALICE);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("the database refuses a duplicate number outright (the backstop behind the allocation)", async () => {
    const one = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    expect(() =>
      h.database.db
        .prepare(
          `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, device_number)
           SELECT 'copy', org_id, user_id, registration_id, identity_key, name, device_number
           FROM messaging_devices WHERE id = ?`,
        )
        .run(one.uuid),
    ).toThrow(/UNIQUE/);
  });

  it("refuses the 128th device with 409 device_numbers_exhausted and stores nothing", async () => {
    // 127 devices this member once had, all revoked.
    const insert = h.database.db.prepare(
      `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, revoked_at, device_number)
       VALUES (?, ?, ?, 1, 'x', 'old', '2026-01-01T00:00:00.000Z', ?)`,
    );
    for (let n = 1; n <= MESSAGING_LIMITS.maxDeviceNumber; n++) insert.run(`old-${n}`, ORG_A, ALICE, n);

    const res = await register(h, ALICE, { identity: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("device_numbers_exhausted");
    expect(res.body.error.details).toEqual({ limit: 127 });
    expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(0);
    expect(h.database.count("messaging_prekeys")).toBe(0);
    // Somebody else is not affected.
    expect((await register(h, BOB, { identity: 2 })).status).toBe(201);
  });
});

describe("migration 202: the device-number backfill", () => {
  const MIGRATIONS = join(REPO_ROOT, "packages/db/src/migrations");

  function apply(db: DatabaseSync, dir: string): void {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) {
      db.exec(statement);
    }
  }

  it("numbers existing rows per member, active devices first, and leaves no duplicates", () => {
    const db = new DatabaseSync(":memory:");
    const dirs = readdirSync(MIGRATIONS)
      .filter((d) => existsSync(join(MIGRATIONS, d, "up.sql")))
      .sort();
    for (const dir of dirs.filter((d) => d < "202_")) apply(db, dir);

    const insert = db.prepare(
      `INSERT INTO messaging_devices (id, org_id, user_id, registration_id, identity_key, name, created_at, revoked_at)
       VALUES (?, ?, ?, 1, 'k', 'n', ?, ?)`,
    );
    // Alice in A: revoked (oldest), active, revoked, active (newest).
    insert.run("a1", ORG_A, ALICE, "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z");
    insert.run("a2", ORG_A, ALICE, "2026-01-02T00:00:00.000Z", null);
    insert.run("a3", ORG_A, ALICE, "2026-01-03T00:00:00.000Z", "2026-02-01T00:00:00.000Z");
    insert.run("a4", ORG_A, ALICE, "2026-01-04T00:00:00.000Z", null);
    // Same instant, told apart by id.
    insert.run("b2", ORG_A, BOB, "2026-01-01T00:00:00.000Z", null);
    insert.run("b1", ORG_A, BOB, "2026-01-01T00:00:00.000Z", null);
    // Alice again, in another workspace: its own sequence.
    insert.run("x1", ORG_B, ALICE, "2026-01-01T00:00:00.000Z", null);

    apply(db, "202_messaging_device_numbers");

    const rows = db.prepare("SELECT id, device_number FROM messaging_devices ORDER BY id").all() as Array<{
      id: string;
      device_number: number;
    }>;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.device_number]))).toEqual({
      a2: 1,
      a4: 2,
      a1: 3,
      a3: 4,
      b1: 1,
      b2: 2,
      x1: 1,
    });
    const index = db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'messaging_devices_member_number_idx'")
      .get() as { sql: string };
    expect(index.sql).toMatch(/UNIQUE INDEX/);
    db.close();
  });

  it("applies cleanly to an empty table, which is what stage and prod have", () => {
    const db = new DatabaseSync(":memory:");
    const dirs = readdirSync(MIGRATIONS)
      .filter((d) => existsSync(join(MIGRATIONS, d, "up.sql")))
      .sort();
    for (const dir of dirs) apply(db, dir);
    expect((db.prepare("SELECT COUNT(*) AS n FROM messaging_devices").get() as { n: number }).n).toBe(0);
    db.close();
  });
});
