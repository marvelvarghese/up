// People client (up-messenger UP-6): URL shapes, methods, paging, errors.

import { describe, expect, it, vi } from "vitest";

import { Up } from "../index.js";
import { NotFoundError, PreconditionFailedError } from "../errors.js";

function capture(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn: typeof fetch = vi.fn(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return { fetch: fn, calls };
}

const ok = <T,>(data: T, cursor: string | null = null) => ({ data, meta: { requestId: "req_t", cursor } });
const client = (fetchImpl: typeof fetch) => new Up({ baseUrl: "https://api.up.test", fetch: fetchImpl });

describe("PeopleClient", () => {
  it("reads the directory, with paging", async () => {
    const member = { userId: "usr_1", displayName: "Asha", email: "a@up.test", role: "viewer", joinedAt: "2026-01-01T00:00:00.000Z" };
    const { fetch, calls } = capture(ok({ members: [member] }, "next"));
    const up = client(fetch);
    expect(await up.people.directory("org_1")).toEqual({ members: [member] });
    expect(calls[0]!.url).toBe("https://api.up.test/v1/organizations/org_1/directory");
    expect(calls[0]!.init.method).toBe("GET");

    const page = await up.people.directoryPage("org_1", { limit: 10, cursor: "abc" });
    expect(page).toEqual({ members: [member], nextCursor: "next" });
    expect(calls[1]!.url).toBe("https://api.up.test/v1/organizations/org_1/directory?limit=10&cursor=abc");
  });

  it("lists, accepts and declines my invitations, with no body and no token", async () => {
    const { fetch, calls } = capture(ok({ invitations: [] }));
    const up = client(fetch);
    await up.people.myInvitations();
    await up.people.acceptInvitation("inv_1");
    await up.people.declineInvitation("inv/2");
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ["GET", "https://api.up.test/v1/invitations/mine"],
      ["POST", "https://api.up.test/v1/invitations/inv_1/accept"],
      ["POST", "https://api.up.test/v1/invitations/inv%2F2/decline"],
    ]);
    expect(calls[1]!.init.body).toBeUndefined();
  });

  it("leaves a workspace", async () => {
    const { fetch, calls } = capture(ok({ member: { id: "mem_1", status: "removed" } }));
    await client(fetch).people.leave("org_1");
    expect([calls[0]!.init.method, calls[0]!.url]).toEqual(["DELETE", "https://api.up.test/v1/organizations/org_1/members/me"]);
  });

  it("surfaces a non-member's 404 and an expired invitation's 412 as typed errors", async () => {
    const notFound = capture({ error: { code: "not_found", message: "Organization not found", details: {}, requestId: "r" } }, 404);
    await expect(client(notFound.fetch).people.directory("org_x")).rejects.toBeInstanceOf(NotFoundError);
    const expired = capture(
      { error: { code: "precondition_failed", message: "This invitation has expired", details: { reason: "invitation_expired" }, requestId: "r" } },
      412,
    );
    await expect(client(expired.fetch).people.acceptInvitation("inv_1")).rejects.toBeInstanceOf(PreconditionFailedError);
  });
});
