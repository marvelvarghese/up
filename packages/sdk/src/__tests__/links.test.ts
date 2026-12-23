// up-media MD-5: link previews. The address goes in the body, never in the
// path or the query, and a picture comes back as bytes.

import { describe, expect, it, vi } from "vitest";

import { Up } from "../index.js";

function capture(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn: typeof fetch = vi.fn(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return answer();
  });
  return { fetch: fn, calls };
}

const client = (fetchImpl: typeof fetch) =>
  new Up({ baseUrl: "https://api.up.test", fetch: fetchImpl, auth: { kind: "bearer", token: "sps_ses_x.y" } });

const ADDRESS = "https://news.example.com/story?id=7";

describe("link previews", () => {
  it("asks for a page's preview with the address in the body", async () => {
    const preview = { url: ADDRESS, title: "A story" };
    const { fetch, calls } = capture(() => new Response(JSON.stringify({ data: { preview }, meta: { requestId: "req_t" } }), { headers: { "content-type": "application/json" } }));
    expect(await client(fetch).links.preview(ADDRESS)).toEqual({ preview });
    expect(calls[0]!.url).toBe("https://api.up.test/v1/link-preview");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ url: ADDRESS });
    expect(calls[0]!.url).not.toContain("example.com");
  });

  it("fetches a page's picture as bytes, with the address in the body", async () => {
    const { fetch, calls } = capture(() => new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-type": "image/png" } }));
    const image = await client(fetch).links.image("https://cdn.example.com/a.png");
    expect(image.contentType).toBe("image/png");
    expect(new Uint8Array(image.bytes!)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(calls[0]!.url).toBe("https://api.up.test/v1/link-preview/image");
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("content-type")).toBe("application/json");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer sps_ses_x.y");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ url: "https://cdn.example.com/a.png" });
  });

  it("a binary GET is still a GET with no body", async () => {
    const { fetch, calls } = capture(() => new Response(new Uint8Array([9]), { headers: { "content-type": "application/octet-stream" } }));
    await client(fetch).messaging.getAttachment("org_1", `att_${"ab".repeat(16)}`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.body).toBeUndefined();
  });
});
