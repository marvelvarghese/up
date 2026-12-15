import { randomBytes } from "node:crypto";
import { ATTACHMENT_ERROR_CODES, ATTACHMENT_LIMITS, type CreateAttachmentResponse } from "@saas/contracts/messaging";
import { route } from "@messaging-worker/router";
import type { Env } from "@messaging-worker/env";
import { MemoryBucket } from "./memory-bucket";
import { ALICE, BOB, CAROL, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, createHarness, json, type Harness } from "./helpers";

// Attachments (up-messenger UP5) through the Worker's real router, with an
// in-memory R2 bucket: who may upload and fetch, the 25 MB cap refused before
// anything is stored, and that the server keeps exactly the bytes it was given.

interface ErrorBody {
  error: { code: string };
}

const UPLOADS = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/attachments`;
const ONE = (id: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/attachments/${id}`;

function call(
  env: Env,
  method: string,
  path: string,
  subjectId: string | null,
  body?: Uint8Array,
  headers: Record<string, string> = {},
): Promise<Response> {
  const h: Record<string, string> = { "x-request-id": "req_test", ...headers };
  if (subjectId) {
    h["x-actor-subject-id"] = subjectId;
    h["x-actor-subject-type"] = "user";
  }
  if (body && !("content-length" in headers)) h["content-length"] = String(body.byteLength);
  if (body) h["content-type"] = "application/octet-stream";
  return route(new Request(`https://messaging.internal${path}`, { method, headers: h, body: body ?? null }), env);
}

describe("Attachments", () => {
  let h: Harness;
  let bucket: MemoryBucket;
  let env: Env;

  beforeEach(() => {
    h = createHarness();
    bucket = new MemoryBucket();
    env = { ...h.env, ATTACHMENTS: bucket as unknown as R2Bucket };
  });
  afterEach(() => h.close());

  it("stores the ciphertext and gives it back to another member, byte for byte", async () => {
    const sealed = new Uint8Array(randomBytes(50_000));
    const res = await call(env, "POST", UPLOADS(), ALICE, sealed);
    expect(res.status).toBe(201);
    const { data } = await json<{ data: CreateAttachmentResponse }>(res);
    expect(data.id).toMatch(/^att_[0-9a-f]{32}$/);
    expect(data.size).toBe(sealed.byteLength);

    const [key] = [...bucket.objects.keys()];
    expect(key).toBe(`${ORG_A}/${data.id}`);
    expect(bucket.objects.get(key!)!.meta).toEqual({ uploader: ALICE });

    const got = await call(env, "GET", ONE(data.id), BOB);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(got.headers.get("cache-control")).toContain("private");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(sealed);
  });

  it("gives every upload a fresh id, even for the same bytes", async () => {
    const sealed = new Uint8Array(randomBytes(100));
    const a = await json<{ data: CreateAttachmentResponse }>(await call(env, "POST", UPLOADS(), ALICE, sealed));
    const b = await json<{ data: CreateAttachmentResponse }>(await call(env, "POST", UPLOADS(), ALICE, sealed));
    expect(a.data.id).not.toBe(b.data.id);
  });

  it("refuses an upload over 25 MB from its Content-Length, before storing anything", async () => {
    const res = await call(env, "POST", UPLOADS(), ALICE, new Uint8Array(16), {
      "content-length": String(ATTACHMENT_LIMITS.maxCiphertextBytes + 1),
    });
    expect(res.status).toBe(413);
    expect((await json<ErrorBody>(res)).error.code).toBe(ATTACHMENT_ERROR_CODES.ATTACHMENT_TOO_LARGE);
    expect(bucket.puts).toBe(0);
  });

  it("accepts a file of exactly 25 MB", async () => {
    const sealed = new Uint8Array(ATTACHMENT_LIMITS.maxCiphertextBytes);
    const res = await call(env, "POST", UPLOADS(), ALICE, sealed);
    expect(res.status).toBe(201);
  });

  it("refuses an upload with no Content-Length", async () => {
    const res = await route(
      new Request(`https://messaging.internal${UPLOADS()}`, {
        method: "POST",
        headers: { "x-request-id": "r", "x-actor-subject-id": ALICE, "x-actor-subject-type": "user" },
      }),
      env,
    );
    expect(res.status).toBe(411);
    expect(bucket.puts).toBe(0);
  });

  it("refuses a body that does not match its Content-Length", async () => {
    const res = await call(env, "POST", UPLOADS(), ALICE, new Uint8Array(100), { "content-length": "50" });
    expect(res.status).toBe(400);
    expect(bucket.puts).toBe(0);
  });

  it("is for members only: another workspace's member gets a 404 both ways", async () => {
    const sealed = new Uint8Array(randomBytes(64));
    const { data } = await json<{ data: CreateAttachmentResponse }>(await call(env, "POST", UPLOADS(), ALICE, sealed));
    expect((await call(env, "GET", ONE(data.id), CAROL)).status).toBe(404);
    expect((await call(env, "POST", UPLOADS(), CAROL, sealed)).status).toBe(404);
    expect(bucket.puts).toBe(1);
  });

  it("does not serve one workspace's attachment under another workspace's path", async () => {
    const sealed = new Uint8Array(randomBytes(64));
    const { data } = await json<{ data: CreateAttachmentResponse }>(await call(env, "POST", UPLOADS(), ALICE, sealed));
    h.directory.add("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", ALICE, "builder");
    expect((await call(env, "GET", ONE(data.id, ORG_B_PUBLIC), ALICE)).status).toBe(404);
  });

  it("answers 404 for an unknown or malformed id", async () => {
    expect((await call(env, "GET", ONE(`att_${"0".repeat(32)}`), ALICE)).status).toBe(404);
    expect((await call(env, "GET", ONE("att_nothex"), ALICE)).status).toBe(404);
  });

  it("needs a signed-in actor", async () => {
    expect((await call(env, "GET", ONE(`att_${"0".repeat(32)}`), null)).status).toBe(401);
  });

  describe("UP-20: deleting", () => {
    async function upload(by: string): Promise<string> {
      const res = await call(env, "POST", UPLOADS(), by, new Uint8Array(randomBytes(64)));
      return (await json<{ data: CreateAttachmentResponse }>(res)).data.id;
    }

    it("its uploader deletes it; after that it is gone for everyone", async () => {
      const id = await upload(ALICE);
      const res = await call(env, "DELETE", ONE(id), ALICE);
      expect(res.status).toBe(200);
      expect((await json<{ data: { deleted: boolean } }>(res)).data).toEqual({ deleted: true });
      expect(bucket.objects.size).toBe(0);
      expect((await call(env, "GET", ONE(id), BOB)).status).toBe(404);
    });

    it("nobody else may: another member gets 404 and the attachment stays", async () => {
      const id = await upload(ALICE);
      const res = await call(env, "DELETE", ONE(id), BOB);
      expect(res.status).toBe(404);
      expect(bucket.objects.size).toBe(1);
      expect((await call(env, "GET", ONE(id), BOB)).status).toBe(200);
    });

    it("a repeat, an unknown id and another workspace's path all get the same 404", async () => {
      const id = await upload(ALICE);
      expect((await call(env, "DELETE", ONE(id), ALICE)).status).toBe(200);
      expect((await call(env, "DELETE", ONE(id), ALICE)).status).toBe(404);
      expect((await call(env, "DELETE", ONE(`att_${"0".repeat(32)}`), ALICE)).status).toBe(404);
      const other = await upload(ALICE);
      expect((await call(env, "DELETE", ONE(other, ORG_B_PUBLIC), ALICE)).status).toBe(404);
      expect(bucket.objects.size).toBe(1);
    });

    it("needs a member of the workspace", async () => {
      const id = await upload(ALICE);
      expect((await call(env, "DELETE", ONE(id), CAROL)).status).toBe(404);
      expect((await call(env, "DELETE", ONE(id), null)).status).toBe(401);
      expect(bucket.objects.size).toBe(1);
    });
  });

  it("answers 503 attachments_unavailable where no bucket is bound (the fallback)", async () => {
    const res = await call(h.env, "POST", UPLOADS(), ALICE, new Uint8Array(10));
    expect(res.status).toBe(503);
    expect((await json<ErrorBody>(res)).error.code).toBe(ATTACHMENT_ERROR_CODES.ATTACHMENTS_UNAVAILABLE);
  });
});
