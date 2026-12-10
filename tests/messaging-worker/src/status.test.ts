import { randomBytes } from "node:crypto";
import { STATUS_LIMITS } from "@saas/contracts/messaging";
import type {
  CreateStatusResponse,
  ListStatusResponse,
  SendMessageResponse,
  StatusItemResponse,
} from "@saas/contracts/messaging";
import worker from "@messaging-worker/index";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  createGroup,
  createHarness,
  failingFetcher,
  json,
  openDirect,
  registerDevice,
  send,
  type Harness,
  type RegisteredDevice,
} from "./helpers";

// Status (up-messenger UP7) through the Worker's real router, on a real
// SQLite database with the repository's migrations: who may post, read and
// delete; what is validated; the cap; and that an expired item is never
// returned. Plus the membership batch check the send path now uses.

interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown> };
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const STATUS = `/v1/organizations/${ORG_A_PUBLIC}/status`;
const item = (id: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/status/${id}`;
const b64 = (bytes: number) => randomBytes(bytes).toString("base64");

async function post(h: Harness, user: string, device: RegisteredDevice, ciphertext = b64(200)): Promise<Response> {
  return h.call("POST", STATUS, user, { authorDeviceId: device.id, ciphertext });
}

async function postOk(h: Harness, user: string, device: RegisteredDevice, ciphertext = b64(200)): Promise<CreateStatusResponse["status"]> {
  const res = await post(h, user, device, ciphertext);
  if (res.status !== 201) throw new Error(`post: ${res.status} ${await res.text()}`);
  return (await json<{ data: CreateStatusResponse }>(res)).data.status;
}

async function list(h: Harness, user: string): Promise<ListStatusResponse["items"]> {
  const res = await h.call("GET", STATUS, user);
  expect(res.status).toBe(200);
  return (await json<{ data: ListStatusResponse }>(res)).data.items;
}

/** Move every stored item `ms` into the past, as if that much time had gone by. */
function age(h: Harness, ms: number, where = "1 = 1"): void {
  const rows = h.database.db.prepare(`SELECT id, created_at, expires_at FROM messaging_status_items WHERE ${where}`).all() as {
    id: string;
    created_at: string;
    expires_at: string;
  }[];
  const update = h.database.db.prepare("UPDATE messaging_status_items SET created_at = ?, expires_at = ? WHERE id = ?");
  for (const row of rows) {
    update.run(
      new Date(Date.parse(row.created_at) - ms).toISOString(),
      new Date(Date.parse(row.expires_at) - ms).toISOString(),
      row.id,
    );
  }
}

const HOUR = 3_600_000;

describe("Status", () => {
  let h: Harness;
  let alicePhone: RegisteredDevice;
  let aliceLaptop: RegisteredDevice;
  let bobPhone: RegisteredDevice;
  let carolPhone: RegisteredDevice;

  beforeEach(async () => {
    h = createHarness();
    alicePhone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice phone" });
    aliceLaptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice laptop" });
    bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob phone" });
    carolPhone = await registerDevice(h, CAROL, ORG_B_PUBLIC, { identity: 3, name: "Carol phone" });
  });

  afterEach(() => h.close());

  describe("posting", () => {
    it("stores the ciphertext and answers an sts_ id that expires 24 hours later", async () => {
      const ciphertext = b64(300);
      const posted = await postOk(h, ALICE, alicePhone, ciphertext);
      expect(posted.id).toMatch(/^sts_[0-9a-f]{32}$/);
      expect(Date.parse(posted.expiresAt) - Date.parse(posted.createdAt)).toBe(STATUS_LIMITS.ttlSeconds * 1000);
      const row = h.database.db.prepare("SELECT * FROM messaging_status_items").get() as Record<string, unknown>;
      expect(row.ciphertext).toBe(ciphertext);
      expect(row.size).toBe(300);
      expect(row.author_user_id).toBe(ALICE);
      expect(row.author_device_id).toBe(alicePhone.uuid);
    });

    it("refuses a non-member with the 404 a missing workspace gets, and an API key with 403", async () => {
      const res = await h.call("POST", STATUS, CAROL, { authorDeviceId: carolPhone.id, ciphertext: b64(10) });
      expect(res.status).toBe(404);
      const key = await h.call("POST", STATUS, "sp_key", { authorDeviceId: alicePhone.id, ciphertext: b64(10) }, "service_principal");
      expect(key.status).toBe(403);
      expect(h.database.count("messaging_status_items")).toBe(0);
    });

    it("needs one of the caller's own active devices in this workspace", async () => {
      for (const device of [bobPhone, carolPhone]) {
        const res = await post(h, ALICE, device);
        expect(res.status).toBe(403);
        expect((await json<ErrorBody>(res)).error.code).toBe("author_device_invalid");
      }
      await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${aliceLaptop.id}`, ALICE);
      expect((await post(h, ALICE, aliceLaptop)).status).toBe(403);
      expect(h.database.count("messaging_status_items")).toBe(0);
    });

    it.each([
      ["not base64", { ciphertext: "not base64!" }],
      ["non-canonical base64", { ciphertext: "AB==" }],
      ["empty", { ciphertext: "" }],
      ["a number", { ciphertext: 42 }],
      ["a bad device id", { authorDeviceId: "dev_nope" }],
      ["an unknown field", { caption: "hello" }],
    ])("refuses a body with %s (422), storing nothing", async (_label, override) => {
      const res = await h.call("POST", STATUS, ALICE, { authorDeviceId: alicePhone.id, ciphertext: b64(10), ...override });
      expect(res.status).toBe(422);
      expect(h.database.count("messaging_status_items")).toBe(0);
    });

    it("takes exactly 700 KiB of ciphertext and refuses a byte more", async () => {
      expect((await post(h, ALICE, alicePhone, b64(STATUS_LIMITS.maxCiphertextBytes))).status).toBe(201);
      const over = await post(h, ALICE, alicePhone, b64(STATUS_LIMITS.maxCiphertextBytes + 1));
      expect(over.status).toBe(422);
      expect(h.database.count("messaging_status_items")).toBe(1);
    });

    it("refuses a body over the cap before asking anyone anything (413)", async () => {
      const calls = h.membershipCalls.authorizationContext.length;
      const res = await h.call("POST", STATUS, ALICE, { authorDeviceId: alicePhone.id, ciphertext: "A".repeat(STATUS_LIMITS.maxPostBodyBytes) });
      expect(res.status).toBe(413);
      expect(h.membershipCalls.authorizationContext.length).toBe(calls);
    });

    it("caps an author at 30 live items per workspace (409); expired ones do not count", async () => {
      for (let i = 0; i < STATUS_LIMITS.maxActivePerAuthor; i++) await postOk(h, ALICE, alicePhone, b64(8));
      const refused = await post(h, ALICE, alicePhone, b64(8));
      expect(refused.status).toBe(409);
      expect((await json<ErrorBody>(refused)).error).toMatchObject({ code: "status_limit_reached", details: { limit: 30 } });
      // Bob's allowance is his own.
      expect((await post(h, BOB, bobPhone)).status).toBe(201);
      // A day later Alice's are gone and she may post again.
      age(h, 24 * HOUR, `author_user_id = '${ALICE}'`);
      expect((await post(h, ALICE, alicePhone)).status).toBe(201);
    });

    it("thirty-five posts at once leave exactly thirty", async () => {
      const results = await Promise.all(Array.from({ length: 35 }, () => post(h, ALICE, alicePhone, b64(8))));
      expect(results.filter((r) => r.status === 201)).toHaveLength(30);
      expect(results.filter((r) => r.status === 409)).toHaveLength(5);
      expect(h.database.count("messaging_status_items")).toBe(30);
    });
  });

  describe("reading", () => {
    it("lists every live item of every member as metadata, newest first, and fetches one with its ciphertext", async () => {
      const first = await postOk(h, ALICE, alicePhone);
      age(h, HOUR);
      const ciphertext = b64(500);
      const second = await postOk(h, BOB, bobPhone, ciphertext);

      const items = await list(h, ALICE);
      expect(items.map((i) => i.id)).toEqual([second.id, first.id]);
      expect(items[0]).toEqual({
        id: second.id,
        authorUserId: BOB,
        authorDeviceId: bobPhone.id,
        createdAt: second.createdAt,
        expiresAt: second.expiresAt,
        size: 500,
      });
      expect(JSON.stringify(items)).not.toContain(ciphertext);

      const res = await h.call("GET", item(second.id), ALICE);
      expect(res.status).toBe(200);
      const body = await json<{ data: StatusItemResponse }>(res);
      expect(body.data.item).toEqual({ ...items[0], ciphertext });
    });

    it("answers a non-member 404 for the list and for an item, and an item of another workspace 404", async () => {
      const posted = await postOk(h, ALICE, alicePhone);
      expect((await h.call("GET", STATUS, CAROL)).status).toBe(404);
      expect((await h.call("GET", item(posted.id), CAROL)).status).toBe(404);
      // Carol asks in her own workspace for Alice's item: there is none there.
      expect((await h.call("GET", item(posted.id, ORG_B_PUBLIC), CAROL)).status).toBe(404);
      expect((await h.call("GET", item("sts_nope"), ALICE)).status).toBe(404);
      expect((await h.call("GET", item(`sts_${"0".repeat(32)}`), ALICE)).status).toBe(404);
    });

    it("never returns an expired item, before or after the sweep", async () => {
      const old = await postOk(h, ALICE, alicePhone);
      age(h, 24 * HOUR);
      // Not swept yet: the row is there, and still nothing serves it.
      expect(h.database.count("messaging_status_items")).toBe(1);
      expect((await h.call("GET", item(old.id), BOB)).status).toBe(404);
      expect((await h.call("DELETE", item(old.id), ALICE)).status).toBe(404);

      const fresh = await postOk(h, BOB, bobPhone);
      expect((await list(h, ALICE)).map((i) => i.id)).toEqual([fresh.id]);
      // Posting and listing removed this workspace's expired row on the way.
      expect(h.database.count("messaging_status_items")).toBe(1);
    });

    it("a minute short of a day it is there; at a day it is not", async () => {
      const posted = await postOk(h, ALICE, alicePhone);
      age(h, 24 * HOUR - 60_000);
      expect((await h.call("GET", item(posted.id), BOB)).status).toBe(200);
      age(h, 60_000);
      expect((await h.call("GET", item(posted.id), BOB)).status).toBe(404);
      expect(await list(h, BOB)).toEqual([]);
    });

    it("drops an author who has left the workspace from the list and from fetches", async () => {
      const bobs = await postOk(h, BOB, bobPhone);
      const alices = await postOk(h, ALICE, alicePhone);
      h.directory.remove(ORG_A, BOB);
      expect((await list(h, ALICE)).map((i) => i.id)).toEqual([alices.id]);
      expect((await h.call("GET", item(bobs.id), ALICE)).status).toBe(404);
      // And Bob, no longer a member, reads nothing at all.
      expect((await h.call("GET", item(alices.id), BOB)).status).toBe(404);
    });

    it("asks membership about every author at once: one batch call per list", async () => {
      h.directory.add(ORG_A, DAVE);
      const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 4 });
      await postOk(h, ALICE, alicePhone);
      await postOk(h, BOB, bobPhone);
      await postOk(h, DAVE, davePhone);
      h.membershipCalls.activeMembers.length = 0;
      expect(await list(h, ALICE)).toHaveLength(3);
      expect(h.membershipCalls.activeMembers).toHaveLength(1);
      expect([...h.membershipCalls.activeMembers[0]!].sort()).toEqual([ALICE, BOB, DAVE].sort());
    });

    it("does not guess when membership cannot be asked about the authors: 503", async () => {
      await postOk(h, BOB, bobPhone);
      const real = h.env.MEMBERSHIP_WORKER!;
      h.env.MEMBERSHIP_WORKER = {
        fetch: (input: RequestInfo, init?: RequestInit) =>
          String(typeof input === "string" ? input : (input as Request).url).endsWith("/active-members")
            ? failingFetcher().fetch(input, init)
            : real.fetch(input, init),
      } as unknown as Fetcher;
      expect((await h.call("GET", STATUS, ALICE)).status).toBe(503);
    });
  });

  describe("deleting", () => {
    it("lets the author delete, and nobody else (403 for a member, 404 for a stranger)", async () => {
      const posted = await postOk(h, ALICE, alicePhone);
      const bob = await h.call("DELETE", item(posted.id), BOB);
      expect(bob.status).toBe(403);
      expect((await h.call("DELETE", item(posted.id), CAROL)).status).toBe(404);
      expect(h.database.count("messaging_status_items")).toBe(1);

      // From any of the author's devices: the route is the person's, not the device's.
      const res = await h.call("DELETE", item(posted.id), ALICE);
      expect(res.status).toBe(200);
      expect((await json<{ data: { status: { id: string; deleted: true } } }>(res)).data.status).toEqual({
        id: posted.id,
        deleted: true,
      });
      expect(h.database.count("messaging_status_items")).toBe(0);
      expect((await h.call("DELETE", item(posted.id), ALICE)).status).toBe(404);
      expect((await h.call("GET", item(posted.id), BOB)).status).toBe(404);
    });
  });

  describe("the cron", () => {
    it("deletes every workspace's expired items and nothing live", async () => {
      await postOk(h, ALICE, alicePhone);
      h.database.db
        .prepare(
          `INSERT INTO messaging_status_items (id, org_id, author_user_id, author_device_id, ciphertext, size, created_at, expires_at)
           VALUES ('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ?, ?, 'AAAA', 3, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
        )
        .run(CAROL, carolPhone.uuid);
      const live = await postOk(h, BOB, bobPhone);
      age(h, 24 * HOUR, `author_user_id = '${ALICE}'`);

      // The Worker's own scheduled handler, as the Cron Trigger calls it.
      await worker.scheduled!({} as ScheduledController, h.env, {} as ExecutionContext);
      const left = h.database.db.prepare("SELECT id FROM messaging_status_items").all() as { id: string }[];
      expect(left).toHaveLength(1);
      expect((await list(h, BOB)).map((i) => i.id)).toEqual([live.id]);
    });
  });

  describe("the key travels as an ordinary message", () => {
    it("a send carrying a Status key (any envelope type) is accepted unchanged, to every member device", async () => {
      h.directory.add(ORG_A, DAVE);
      const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 4 });
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const res = await send(h, ALICE, group, alicePhone, [
        { to: aliceLaptop, text: "status key", type: 9 },
        { to: bobPhone, text: "status key", type: 9 },
        { to: davePhone, text: "status key", type: 9 },
      ]);
      expect(res.status).toBe(201);
      expect((await json<{ data: SendMessageResponse }>(res)).data.envelopes).toHaveLength(3);
      expect(h.mailbox(bobPhone).count("envelopes")).toBe(1);
    });
  });
});

describe("the send path asks membership once per send (UP-9)", () => {
  let h: Harness;
  afterEach(() => h.close());

  it("a group of five: one batch call for the four others, no per-member calls", async () => {
    h = createHarness();
    const others = [BOB, DAVE, `usr_${"e1".padStart(32, "0")}`, `usr_${"f1".padStart(32, "0")}`];
    for (const user of others.slice(1)) h.directory.add(ORG_A, user);
    const alicePhone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const devices: RegisteredDevice[] = [];
    for (let i = 0; i < others.length; i++) devices.push(await registerDevice(h, others[i]!, ORG_A_PUBLIC, { identity: 10 + i }));
    const group = await createGroup(h, ALICE, others);

    h.membershipCalls.authorizationContext.length = 0;
    h.membershipCalls.activeMembers.length = 0;
    const res = await send(h, ALICE, group, alicePhone, devices.map((to) => ({ to, text: "hi" })));
    expect(res.status).toBe(201);
    // The caller's own gate, then ONE question about the other four.
    expect(h.membershipCalls.authorizationContext).toEqual([ALICE]);
    expect(h.membershipCalls.activeMembers).toHaveLength(1);
    expect([...h.membershipCalls.activeMembers[0]!].sort()).toEqual([...others].sort());
  });

  it("a direct send: one batch call for the other person", async () => {
    h = createHarness();
    const alicePhone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    const bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    const direct = await openDirect(h, ALICE, BOB);
    h.membershipCalls.authorizationContext.length = 0;
    h.membershipCalls.activeMembers.length = 0;
    expect((await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "hi" }])).status).toBe(201);
    expect(h.membershipCalls.authorizationContext).toEqual([ALICE]);
    expect(h.membershipCalls.activeMembers).toEqual([[BOB]]);
  });
});
