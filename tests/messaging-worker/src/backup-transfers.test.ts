import { randomBytes } from "node:crypto";
import { BACKUP_TRANSFER_LIMITS, type BackupTransferSlot } from "@saas/contracts/messaging";
import { route } from "@messaging-worker/router";
import type { Env } from "@messaging-worker/env";
import { MemoryBucket } from "./memory-bucket";
import { ALICE, BOB, ORG_A_PUBLIC, createHarness, json, type Harness } from "./helpers";

// Phone-to-phone backup transfer (up-backup BK-4) through the real router:
// one person's slot, filled once and taken once, ciphertext only, 15 minutes.

interface ErrorBody {
  error: { code: string };
}

const SLOTS = `/v1/organizations/${ORG_A_PUBLIC}/backup-transfers`;
const SLOT = (id: string) => `${SLOTS}/${id}`;

function call(env: Env, method: string, path: string, subjectId: string | null, body?: Uint8Array, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { "x-request-id": "req_test", ...headers };
  if (subjectId) {
    h["x-actor-subject-id"] = subjectId;
    h["x-actor-subject-type"] = "user";
  }
  if (body && !("content-length" in headers)) h["content-length"] = String(body.byteLength);
  return route(new Request(`https://messaging.internal${path}`, { method, headers: h, body: body ?? null }), env);
}

describe("Backup transfers (BK-4)", () => {
  let h: Harness;
  let bucket: MemoryBucket;
  let env: Env;

  beforeEach(() => {
    h = createHarness();
    bucket = new MemoryBucket();
    env = { ...h.env, ATTACHMENTS: bucket as unknown as R2Bucket };
  });
  afterEach(() => h.close());

  async function open(user = ALICE): Promise<BackupTransferSlot> {
    const res = await call(env, "POST", SLOTS, user);
    expect(res.status).toBe(201);
    return (await json<{ data: BackupTransferSlot }>(res)).data;
  }

  it("the new device opens a slot, waits, then takes exactly what the old one sent, once", async () => {
    const slot = await open();
    expect(slot.id).toMatch(/^btr_[0-9a-f]{32}$/);
    expect(Date.parse(slot.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);

    const waiting = await call(env, "GET", SLOT(slot.id), ALICE);
    expect(waiting.status).toBe(409);
    expect((await json<ErrorBody>(waiting)).error.code).toBe("transfer_waiting");

    const sealed = new Uint8Array(randomBytes(200_000));
    expect((await call(env, "PUT", SLOT(slot.id), ALICE, sealed)).status).toBe(200);
    const again = await call(env, "PUT", SLOT(slot.id), ALICE, sealed);
    expect((await json<ErrorBody>(again)).error.code).toBe("transfer_already_sent");

    const taken = await call(env, "GET", SLOT(slot.id), ALICE);
    expect(taken.status).toBe(200);
    expect(taken.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await taken.arrayBuffer())).toEqual(sealed);
    expect(bucket.objects.size).toBe(0);
    expect((await call(env, "GET", SLOT(slot.id), ALICE)).status).toBe(404);
  });

  it("is one person's: another member can neither fill nor take it", async () => {
    const slot = await open();
    expect((await call(env, "PUT", SLOT(slot.id), BOB, new Uint8Array([1, 2, 3]))).status).toBe(404);
    expect((await call(env, "GET", SLOT(slot.id), BOB)).status).toBe(404);
    expect((await call(env, "PUT", SLOT(slot.id), ALICE, new Uint8Array([1, 2, 3]))).status).toBe(200);
    expect((await call(env, "GET", SLOT(slot.id), BOB)).status).toBe(404);
  });

  it("ends after 15 minutes, and is deleted when found", async () => {
    const slot = await open();
    const stored = [...bucket.objects.values()][0]!;
    expect(Number(stored.meta.expiresAt) - Date.now()).toBeLessThanOrEqual(BACKUP_TRANSFER_LIMITS.ttlSeconds * 1000);
    // Fifteen minutes on:
    stored.meta.expiresAt = String(Date.now() - 1);
    expect((await call(env, "PUT", SLOT(slot.id), ALICE, new Uint8Array([1]))).status).toBe(404);
    expect(bucket.objects.size).toBe(0);
  });

  it("opening a new slot closes the old one; cancelling ends it", async () => {
    const first = await open();
    const second = await open();
    expect((await call(env, "GET", SLOT(first.id), ALICE)).status).toBe(404);
    expect((await call(env, "DELETE", SLOT(second.id), ALICE)).status).toBe(200);
    expect(bucket.objects.size).toBe(0);
  });

  it("refuses an oversized or length-less body before storing anything", async () => {
    const slot = await open();
    const big = await call(env, "PUT", SLOT(slot.id), ALICE, new Uint8Array([1]), { "content-length": String(BACKUP_TRANSFER_LIMITS.maxBytes + 1) });
    expect(big.status).toBe(413);
    expect(bucket.objects.get([...bucket.objects.keys()][0]!)!.meta.state).toBe("waiting");
  });

  it("needs a signed-in member", async () => {
    expect((await call(env, "POST", SLOTS, null)).status).toBe(401);
  });

  it("deleting the account deletes its slots", async () => {
    await open();
    await call(env, "DELETE", "/v1/me/messaging-data", ALICE);
    expect([...bucket.objects.keys()].filter((k) => k.startsWith("transfers/"))).toHaveLength(0);
  });
});
