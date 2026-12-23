import { randomBytes } from "node:crypto";
import { createSqlExecutor } from "@saas/db/d1";
import { createAttachmentIndexRepository } from "@saas/db/messaging";
import { route } from "@messaging-worker/router";
import type { Env } from "@messaging-worker/env";
import { backfillAttachmentIndex, deleteUploadsBy } from "../../../apps/messaging-worker/src/handlers/attachments";
import { sweepAttachmentBackfill } from "../../../apps/messaging-worker/src/scheduled";
import { MemoryBucket } from "./memory-bucket";
import { ALICE, BOB, ORG_A, ORG_A_PUBLIC, ORG_B, createHarness, json, registerDevice, type Harness } from "./helpers";

// up-hardening HD-9: the server keeps a row per attachment (which workspace,
// which id, who uploaded it), so deleting an account finds that account's
// uploads in pages instead of listing every object of its workspaces; a
// one-time backfill records what was uploaded before the rows existed.

const UPLOADS = `/v1/organizations/${ORG_A_PUBLIC}/attachments`;

function call(env: Env, method: string, path: string, subjectId: string, body?: Uint8Array): Promise<Response> {
  const headers: Record<string, string> = { "x-request-id": "req_test", "x-actor-subject-id": subjectId, "x-actor-subject-type": "user" };
  if (body) {
    headers["content-length"] = String(body.byteLength);
    headers["content-type"] = "application/octet-stream";
  }
  return route(new Request(`https://messaging.internal${path}`, { method, headers, body: body ?? null }), env);
}

describe("HD-9: the attachment index", () => {
  let h: Harness;
  let bucket: MemoryBucket;
  let env: Env;

  const rows = () =>
    h.database.db.prepare("SELECT org_id, id, uploader_user_id, size FROM messaging_attachments ORDER BY id").all() as Array<{
      org_id: string;
      id: string;
      uploader_user_id: string;
      size: number;
    }>;
  const index = () => createAttachmentIndexRepository(createSqlExecutor(h.database.binding));
  const upload = async (who: string, bytes = 64): Promise<string> => {
    const res = await call(env, "POST", UPLOADS, who, new Uint8Array(randomBytes(bytes)));
    expect(res.status).toBe(201);
    return (await json<{ data: { id: string } }>(res)).data.id;
  };
  /** An object as it was stored before the index existed: in the bucket, with no row. */
  const legacy = (org: string, n: number, who: string) =>
    bucket.put(`${org}/att_${n.toString(16).padStart(32, "0")}`, new Uint8Array(8), { customMetadata: { uploader: who } });

  beforeEach(() => {
    h = createHarness();
    bucket = new MemoryBucket();
    env = { ...h.env, ATTACHMENTS: bucket as unknown as R2Bucket };
  });
  afterEach(() => h.close());

  it("an upload is recorded with its workspace, its id, its uploader and its size, and nothing else", async () => {
    const id = await upload(ALICE, 300);
    expect(rows()).toEqual([{ org_id: ORG_A, id, uploader_user_id: ALICE, size: 300 }]);
  });

  it("the uploader's delete removes the row with the object; someone else's attempt removes neither", async () => {
    const id = await upload(ALICE);
    expect((await call(env, "DELETE", `${UPLOADS}/${id}`, BOB)).status).toBe(404);
    expect(rows()).toHaveLength(1);
    expect(bucket.objects.size).toBe(1);
    expect((await call(env, "DELETE", `${UPLOADS}/${id}`, ALICE)).status).toBe(200);
    expect(rows()).toHaveLength(0);
    expect(bucket.objects.size).toBe(0);
  });

  it("an upload that cannot be recorded stores nothing", async () => {
    h.database.db.exec("DROP TABLE messaging_attachments");
    const res = await call(env, "POST", UPLOADS, ALICE, new Uint8Array(randomBytes(32)));
    expect(res.status).toBe(503);
    expect(bucket.objects.size).toBe(0);
  });

  describe("deleting an account", () => {
    beforeEach(async () => {
      await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    });

    it("deletes her uploads from the index, without listing the bucket once the backfill is done", async () => {
      const mine = [await upload(ALICE), await upload(ALICE)];
      const his = await upload(BOB);
      await index().saveBackfill({ cursor: null, done: true }, new Date());
      bucket.listedPrefixes.length = 0;

      const res = await call(env, "DELETE", "/v1/me/messaging-data", ALICE);
      expect(res.status).toBe(200);
      expect((await json<{ data: { deleted: { attachments: number } } }>(res)).data.deleted.attachments).toBe(2);

      expect([...bucket.objects.keys()]).toEqual([`${ORG_A}/${his}`]);
      expect(rows().map((r) => r.id)).toEqual([his]);
      // The only listing is of her own backup-transfer slots; no workspace is walked.
      expect(bucket.listedPrefixes).toEqual([`transfers/${ALICE}/`]);
      expect(mine).toHaveLength(2);
    });

    it("deletes several pages of uploads in one call, and only hers", async () => {
      const repo = index();
      await repo.saveBackfill({ cursor: null, done: true }, new Date());
      const total = 5 * 500 + 7; // under one call's worth (ten pages of 500)
      const many = Array.from({ length: total }, (_, i) => ({ orgId: ORG_A, id: `att_${i.toString(16).padStart(32, "0")}`, uploaderUserId: ALICE, size: 1 }));
      for (let i = 0; i < many.length; i += 500) await repo.recordMany(many.slice(i, i + 500), new Date());
      for (const a of many) bucket.objects.set(`${a.orgId}/${a.id}`, { bytes: new Uint8Array(1), meta: { uploader: ALICE } });
      await upload(BOB);

      const first = await deleteUploadsBy(bucket as unknown as R2Bucket, repo, ALICE, [ORG_A]);
      expect(first).toEqual({ deleted: total, more: false });
      expect(bucket.objects.size).toBe(1);
      expect(rows()).toHaveLength(1);
    });

    it("with more than a call's worth, stops, reports more, and finishes on the next call", async () => {
      const repo = index();
      await repo.saveBackfill({ cursor: null, done: true }, new Date());
      const total = 10 * 500 + 3;
      const many = Array.from({ length: total }, (_, i) => ({ orgId: ORG_A, id: `att_${i.toString(16).padStart(32, "0")}`, uploaderUserId: ALICE, size: 1 }));
      for (let i = 0; i < many.length; i += 500) await repo.recordMany(many.slice(i, i + 500), new Date());

      const first = await deleteUploadsBy(bucket as unknown as R2Bucket, repo, ALICE, [ORG_A]);
      expect(first).toEqual({ deleted: 5000, more: true });
      expect(rows()).toHaveLength(3);
      // What went is gone for good; the three left are under a page, so the next call finishes.
      const res = await call(env, "DELETE", "/v1/me/messaging-data", ALICE);
      expect(res.status).toBe(200);
      expect(rows()).toHaveLength(0);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}'`)).toBe(0);
    });

    it("answers 503 and keeps the account's rows while uploads remain", async () => {
      const repo = index();
      await repo.saveBackfill({ cursor: null, done: true }, new Date());
      const many = Array.from({ length: 5001 }, (_, i) => ({ orgId: ORG_A, id: `att_${i.toString(16).padStart(32, "0")}`, uploaderUserId: ALICE, size: 1 }));
      for (let i = 0; i < many.length; i += 500) await repo.recordMany(many.slice(i, i + 500), new Date());
      const res = await call(env, "DELETE", "/v1/me/messaging-data", ALICE);
      expect(res.status).toBe(503);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}'`)).toBe(1);
      expect((await call(env, "DELETE", "/v1/me/messaging-data", ALICE)).status).toBe(200);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}'`)).toBe(0);
    });

    it("until the backfill has finished, uploads made before the index are still found by listing", async () => {
      await legacy(ORG_A, 1, ALICE);
      await legacy(ORG_A, 2, BOB);
      const indexed = await upload(ALICE);
      const res = await call(env, "DELETE", "/v1/me/messaging-data", ALICE);
      expect(res.status).toBe(200);
      expect((await json<{ data: { deleted: { attachments: number } } }>(res)).data.deleted.attachments).toBe(2);
      expect([...bucket.objects.values()].map((o) => o.meta.uploader)).toEqual([BOB]);
      expect(rows().map((r) => r.id)).not.toContain(indexed);
    });
  });

  describe("the one-time backfill", () => {
    it.each([
      ["with metadata in the listing", true],
      ["asking about each object when the listing has none", false],
    ])("records every attachment already in the bucket with its uploader, across runs, then never runs again (%s)", async (_name, listsMetadata) => {
      bucket = new MemoryBucket({ listsMetadata });
      env = { ...h.env, ATTACHMENTS: bucket as unknown as R2Bucket };
      const total = 95;
      for (let i = 0; i < total; i++) await legacy(i % 2 ? ORG_A : ORG_B, i, i % 3 ? ALICE : BOB);
      // Not attachments: a backup transfer, and an object with no uploader.
      await bucket.put("transfers/usr_x/btr_1", new Uint8Array(4), { customMetadata: { owner: ALICE } });
      await bucket.put(`${ORG_A}/att_${"f".repeat(32)}`, new Uint8Array(4), {});

      let runs = 0;
      while ((await index().backfillState()).done === false) {
        runs += 1;
        expect(runs).toBeLessThan(20);
        await sweepAttachmentBackfill(env);
      }
      expect(runs).toBeGreaterThan(listsMetadata ? 0 : 1);
      const recorded = rows();
      expect(recorded).toHaveLength(total);
      expect(recorded.filter((r) => r.uploader_user_id === BOB)).toHaveLength(Math.ceil(total / 3));
      expect(recorded.every((r) => r.size === 8)).toBe(true);

      // Done: another run reads nothing.
      bucket.lists = 0;
      expect(await sweepAttachmentBackfill(env)).toBe(0);
      expect(bucket.lists).toBe(0);
    });

    it("leaves a row an upload already made, and carries on from its saved cursor", async () => {
      const id = await upload(ALICE, 300);
      for (let i = 0; i < 60; i++) await legacy(ORG_A, i, BOB);
      const repo = index();
      // A run cut short after its first page: that page is recorded and its cursor saved.
      await expect(backfillAttachmentIndex(new MemoryBucketView(bucket, 1) as unknown as R2Bucket, repo)).rejects.toThrow("cut short");
      expect(rows().length).toBeGreaterThanOrEqual(39);
      const state = await repo.backfillState();
      expect(state.done).toBe(false);
      expect(state.cursor).not.toBeNull();
      await backfillAttachmentIndex(bucket as unknown as R2Bucket, repo);
      expect((await repo.backfillState()).done).toBe(true);
      expect(rows()).toHaveLength(61);
      expect(rows().find((r) => r.id === id)).toEqual({ org_id: ORG_A, id, uploader_user_id: ALICE, size: 300 });
    });

    it("does nothing where no bucket is bound", async () => {
      expect(await sweepAttachmentBackfill(h.env)).toBe(0);
    });
  });
});

/** A bucket that fails after `pages` listings, as a run cut short would. */
class MemoryBucketView {
  private listed = 0;
  constructor(private readonly inner: MemoryBucket, private readonly pages: number) {}
  list(options: Parameters<MemoryBucket["list"]>[0]) {
    if (this.listed >= this.pages) return Promise.reject(new Error("cut short"));
    this.listed += 1;
    return this.inner.list(options);
  }
  head(key: string) {
    return this.inner.head(key);
  }
}
