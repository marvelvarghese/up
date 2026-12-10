// UP7 (task UP-9): profile photos and Status. URL shapes, methods, raw bodies,
// binary answers and 304s.

import { describe, expect, it, vi } from "vitest";

import { Up } from "../index.js";
import { NotFoundError } from "../errors.js";

type Answer = () => Response;
function capture(answer: Answer) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn: typeof fetch = vi.fn(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return answer();
  });
  return { fetch: fn, calls };
}

const json = (data: unknown, status = 200) => () =>
  new Response(JSON.stringify({ data, meta: { requestId: "req_t", cursor: null } }), {
    status,
    headers: { "content-type": "application/json" },
  });
const client = (fetchImpl: typeof fetch) =>
  new Up({ baseUrl: "https://api.up.test", fetch: fetchImpl, auth: { kind: "bearer", token: "sps_ses_x.y" } });

describe("profile photos", () => {
  it("uploads the raw bytes with the image's content type, not JSON", async () => {
    const { fetch, calls } = capture(json({ photo: { url: "/v1/auth/profile/photo?v=abc", version: "abc", contentType: "image/webp", size: 3 } }));
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await client(fetch).auth.setProfilePhoto(bytes, "image/webp");
    expect(result.photo.version).toBe("abc");
    expect(calls[0]!.url).toBe("https://api.up.test/v1/auth/profile/photo");
    expect(calls[0]!.init.method).toBe("PUT");
    expect(new Headers(calls[0]!.init.headers).get("content-type")).toBe("image/webp");
    expect(calls[0]!.init.body).toBe(bytes);
  });

  it("deletes, and sets the about line through updateProfile", async () => {
    const { fetch, calls } = capture(json({ photo: null, deleted: true }));
    const up = client(fetch);
    await up.auth.deleteProfilePhoto();
    await up.auth.updateProfile({ about: "Hello" });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ["DELETE", "https://api.up.test/v1/auth/profile/photo"],
      ["PATCH", "https://api.up.test/v1/auth/profile"],
    ]);
    expect(calls[1]!.init.body).toBe(JSON.stringify({ about: "Hello" }));
  });

  it("fetches a member's photo as bytes, with the session and the version", async () => {
    const { fetch, calls } = capture(
      () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { "content-type": "image/jpeg", etag: '"v1"' } }),
    );
    const photo = await client(fetch).people.memberPhoto("org_1", "usr_2", "v1");
    expect(calls[0]!.url).toBe("https://api.up.test/v1/organizations/org_1/members/usr_2/photo?v=v1");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer sps_ses_x.y");
    expect(photo.status).toBe(200);
    expect(new Uint8Array(photo.bytes!)).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(photo.contentType).toBe("image/jpeg");
    expect(photo.etag).toBe('"v1"');
  });

  it("answers a 304 with no bytes, and throws the decoded error on a 404", async () => {
    const notModified = capture(() => new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    const photo = await client(notModified.fetch).people.memberPhoto("org_1", "usr_2", undefined, {
      headers: { "if-none-match": '"v1"' },
    });
    expect(photo).toEqual({ status: 304, bytes: null, contentType: null, etag: '"v1"' });
    expect(new Headers(notModified.calls[0]!.init.headers).get("if-none-match")).toBe('"v1"');

    const missing = capture(
      () =>
        new Response(JSON.stringify({ error: { code: "not_found", message: "Not found", details: {}, requestId: "r" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
    );
    await expect(client(missing.fetch).auth.getProfilePhoto("v1")).rejects.toBeInstanceOf(NotFoundError);
    expect(missing.calls[0]!.url).toBe("https://api.up.test/v1/auth/profile/photo?v=v1");
  });
});

describe("Status", () => {
  it("posts, lists, fetches and deletes", async () => {
    const { fetch, calls } = capture(json({}));
    const up = client(fetch);
    await up.messaging.postStatus("org_1", { authorDeviceId: "dev_1", ciphertext: "AAAA" });
    await up.messaging.listStatus("org_1");
    await up.messaging.getStatus("org_1", "sts_1");
    await up.messaging.deleteStatus("org_1", "sts_1");
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ["POST", "https://api.up.test/v1/organizations/org_1/status"],
      ["GET", "https://api.up.test/v1/organizations/org_1/status"],
      ["GET", "https://api.up.test/v1/organizations/org_1/status/sts_1"],
      ["DELETE", "https://api.up.test/v1/organizations/org_1/status/sts_1"],
    ]);
    expect(calls[0]!.init.body).toBe(JSON.stringify({ authorDeviceId: "dev_1", ciphertext: "AAAA" }));
  });
});
