import { endMessagingForRemovedMember } from "../../../apps/membership-worker/src/messaging-client";

// up-hardening HD-8: the one call membership-worker makes to messaging-worker,
// when a person's membership of a workspace has ended.

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = { subjectId: `usr_${"1".repeat(32)}`, subjectType: "user" };

function messaging(answers: Array<number | "throw">): { fetcher: Fetcher; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = {
    fetch(input: string, init?: RequestInit): Promise<Response> {
      calls.push({ url: String(input), init: init ?? {} });
      const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!;
      if (answer === "throw") return Promise.reject(new Error("unreachable"));
      return Promise.resolve(new Response("{}", { status: answer }));
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

describe("HD-8: telling messaging-worker a membership has ended", () => {
  const realWarn = console.warn;
  let warned: unknown[][];
  beforeEach(() => {
    warned = [];
    console.warn = (...args: unknown[]) => void warned.push(args);
  });
  afterEach(() => {
    console.warn = realWarn;
  });

  it("POSTs the internal route for that workspace and person, naming itself, with no actor header", async () => {
    const m = messaging([200]);
    expect(await endMessagingForRemovedMember({ MESSAGING_WORKER: m.fetcher }, ORG, USER, "req_1")).toBe(true);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.url).toBe(`http://messaging-worker/v1/internal/organizations/org_${ORG.replace(/-/g, "")}/members/${USER.subjectId}/removed`);
    expect(m.calls[0]!.init.method).toBe("POST");
    const headers = new Headers(m.calls[0]!.init.headers);
    expect(headers.get("x-internal-caller")).toBe("membership-worker");
    expect(headers.get("x-request-id")).toBe("req_1");
    expect(headers.get("x-actor-subject-id")).toBeNull();
  });

  it("tries once more after a failure or an error", async () => {
    for (const first of [503, "throw"] as const) {
      const m = messaging([first, 200]);
      expect(await endMessagingForRemovedMember({ MESSAGING_WORKER: m.fetcher }, ORG, USER, "req_1")).toBe(true);
      expect(m.calls).toHaveLength(2);
    }
  });

  it("gives up after two tries, says so without naming anyone, and never throws", async () => {
    const m = messaging(["throw", 503]);
    expect(await endMessagingForRemovedMember({ MESSAGING_WORKER: m.fetcher }, ORG, USER, "req_1")).toBe(false);
    expect(m.calls).toHaveLength(2);
    expect(warned).toHaveLength(1);
    const line = JSON.stringify(warned);
    expect(line).toContain("membership.messaging_end_failed");
    expect(line).not.toContain(USER.subjectId);
    expect(line).not.toContain(ORG);
  });

  it("an API key has no devices: nothing is called", async () => {
    const m = messaging([200]);
    expect(await endMessagingForRemovedMember({ MESSAGING_WORKER: m.fetcher }, ORG, { subjectId: "sp_1", subjectType: "service_principal" }, "req_1")).toBe(true);
    expect(m.calls).toHaveLength(0);
  });

  it("without the binding it reports that messaging was not told", async () => {
    expect(await endMessagingForRemovedMember({}, ORG, USER, "req_1")).toBe(false);
  });
});
