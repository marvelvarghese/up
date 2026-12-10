import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type { ConversationResponse, ListConversationsResponse, PublicConversation } from "@saas/contracts/messaging";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B,
  ORG_B_PUBLIC,
  createGroup,
  createHarness,
  failingFetcher,
  json,
  openDirect,
  type Harness,
} from "./helpers";

interface Envelope<T> {
  data: T;
  meta: { requestId: string; cursor: string | null };
}
interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown> };
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const ERIN = `usr_${"e21".padStart(32, "0")}`;
const NOBODY = `usr_${"dead".padStart(32, "0")}`;

const path = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/conversations`;
const one = (id: string, org = ORG_A_PUBLIC) => `${path(org)}/${id}`;
const members = (id: string, org = ORG_A_PUBLIC) => `${one(id, org)}/members`;

async function get(h: Harness, user: string, id: string): Promise<PublicConversation> {
  const res = await h.call("GET", one(id), user);
  if (res.status !== 200) throw new Error(`get: ${res.status}`);
  return (await json<Envelope<ConversationResponse>>(res)).data.conversation;
}

const ids = (conversation: PublicConversation): string[] => conversation.members.map((m) => m.userId).sort();
const roles = (conversation: PublicConversation): Record<string, string> =>
  Object.fromEntries(conversation.members.map((m) => [m.userId, m.role]));

describe("conversations", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    h.directory.add(ORG_A, DAVE).add(ORG_A, ERIN);
  });

  afterEach(() => {
    h.close();
  });

  // ── Direct ────────────────────────────────────────────────

  describe("POST /conversations, direct", () => {
    it("opens a conversation between the caller and another member", async () => {
      const res = await h.call("POST", path(), ALICE, { kind: "direct", userId: BOB });
      expect(res.status).toBe(201);
      const { conversation } = (await json<Envelope<ConversationResponse>>(res)).data;
      expect(conversation.id).toMatch(/^cnv_[0-9a-f]{32}$/);
      expect(conversation.kind).toBe("direct");
      expect(conversation.createdBy).toBe(ALICE);
      expect(ids(conversation)).toEqual([ALICE, BOB].sort());
      // Nobody administers a direct conversation.
      expect(roles(conversation)).toEqual({ [ALICE]: "member", [BOB]: "member" });
      // There is no title, on the wire or in the table.
      expect(Object.keys(conversation).sort()).toEqual(["createdAt", "createdBy", "id", "kind", "members"]);
    });

    it("is idempotent: the same pair gets the same conversation, whoever asks", async () => {
      const first = await h.call("POST", path(), ALICE, { kind: "direct", userId: BOB });
      const again = await h.call("POST", path(), ALICE, { kind: "direct", userId: BOB });
      const reversed = await h.call("POST", path(), BOB, { kind: "direct", userId: ALICE });
      expect([first.status, again.status, reversed.status]).toEqual([201, 200, 200]);

      const a = (await json<Envelope<ConversationResponse>>(first)).data.conversation;
      const b = (await json<Envelope<ConversationResponse>>(again)).data.conversation;
      const c = (await json<Envelope<ConversationResponse>>(reversed)).data.conversation;
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      expect(h.database.count("messaging_conversations")).toBe(1);
      expect(h.database.count("messaging_conversation_members")).toBe(2);
      // One conversation was created, so one event.
      expect(h.database.count("events_event_log", "type = 'conversation.created'")).toBe(1);
    });

    it("creates exactly one conversation when both members ask at the same moment, many times over", async () => {
      h.close();
      h = createHarness({ jitter: true });
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          i % 2 === 0
            ? h.call("POST", path(), ALICE, { kind: "direct", userId: BOB })
            : h.call("POST", path(), BOB, { kind: "direct", userId: ALICE }),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 200)).toHaveLength(19);
      const seen = new Set<string>();
      for (const res of responses) seen.add((await json<Envelope<ConversationResponse>>(res)).data.conversation.id);
      expect(seen.size).toBe(1);
      expect(h.database.count("messaging_conversations")).toBe(1);
      expect(h.database.count("messaging_conversation_members")).toBe(2);
    });

    it("is a different conversation for a different pair, and in a different workspace", async () => {
      h.directory.add(ORG_B, ALICE).add(ORG_B, BOB);
      const ab = await openDirect(h, ALICE, BOB);
      const ad = await openDirect(h, ALICE, DAVE);
      const abElsewhere = await openDirect(h, ALICE, BOB, ORG_B_PUBLIC);
      expect(new Set([ab, ad, abElsewhere]).size).toBe(3);
    });

    it("cannot be opened with yourself", async () => {
      const res = await h.call("POST", path(), ALICE, { kind: "direct", userId: ALICE });
      expect(res.status).toBe(422);
      expect(h.database.count("messaging_conversations")).toBe(0);
    });

    it.each([
      ["a member of another workspace", CAROL],
      ["an id that names nobody", NOBODY],
    ])("answers the same 404 for %s", async (_label, userId) => {
      const res = await h.call("POST", path(), ALICE, { kind: "direct", userId });
      expect(res.status).toBe(404);
      expect((await json<ErrorBody>(res)).error).toMatchObject({ code: "not_found", message: "Not found" });
      expect(h.database.count("messaging_conversations")).toBe(0);
    });

    it("answers 404 for a member who was removed from the workspace", async () => {
      h.directory.remove(ORG_A, BOB);
      expect((await h.call("POST", path(), ALICE, { kind: "direct", userId: BOB })).status).toBe(404);
    });

    it("answers 503, not 404, when membership cannot be asked", async () => {
      // The caller's own check must pass first; then the directory goes away.
      let calls = 0;
      const real = h.env.MEMBERSHIP_WORKER!;
      h.env.MEMBERSHIP_WORKER = {
        fetch: (input: RequestInfo, init?: RequestInit) => (++calls === 1 ? real.fetch(input, init) : failingFetcher().fetch(input, init)),
      } as unknown as Fetcher;
      const res = await h.call("POST", path(), ALICE, { kind: "direct", userId: BOB });
      expect(res.status).toBe(503);
      expect(h.database.count("messaging_conversations")).toBe(0);
    });
  });

  // ── Groups ────────────────────────────────────────────────

  describe("POST /conversations, group", () => {
    it("creates a group with the caller as its admin", async () => {
      const res = await h.call("POST", path(), ALICE, { kind: "group", userIds: [BOB, DAVE] });
      expect(res.status).toBe(201);
      const { conversation } = (await json<Envelope<ConversationResponse>>(res)).data;
      expect(conversation.kind).toBe("group");
      expect(roles(conversation)).toEqual({ [ALICE]: "admin", [BOB]: "member", [DAVE]: "member" });
    });

    it("is not idempotent: the same people can have two groups", async () => {
      const a = await createGroup(h, ALICE, [BOB]);
      const b = await createGroup(h, ALICE, [BOB]);
      expect(a).not.toBe(b);
    });

    it("ignores the caller's own id and repeats in the list", async () => {
      const res = await h.call("POST", path(), ALICE, { kind: "group", userIds: [ALICE, BOB, BOB] });
      expect(res.status).toBe(201);
      expect(ids((await json<Envelope<ConversationResponse>>(res)).data.conversation)).toEqual([ALICE, BOB].sort());
    });

    it("needs at least two members in total", async () => {
      for (const userIds of [[], [ALICE]]) {
        const res = await h.call("POST", path(), ALICE, { kind: "group", userIds });
        expect(res.status).toBe(422);
      }
      expect(h.database.count("messaging_conversations")).toBe(0);
    });

    it("takes a hundred members and refuses a hundred and one", async () => {
      const crowd = Array.from({ length: 100 }, (_, i) => `usr_${String(i).padStart(32, "0")}`);
      for (const user of crowd) h.directory.add(ORG_A, user);

      const full = await h.call("POST", path(), ALICE, { kind: "group", userIds: crowd.slice(0, 99) });
      expect(full.status).toBe(201);
      expect((await json<Envelope<ConversationResponse>>(full)).data.conversation.members).toHaveLength(
        MESSAGING_LIMITS.maxConversationMembers,
      );

      const tooMany = await h.call("POST", path(), ALICE, { kind: "group", userIds: crowd });
      expect(tooMany.status).toBe(422);
      expect(h.database.count("messaging_conversations")).toBe(1);
    });

    it("refuses a group naming anyone who is not an active member, without saying who", async () => {
      for (const stranger of [CAROL, NOBODY]) {
        const res = await h.call("POST", path(), ALICE, { kind: "group", userIds: [BOB, stranger] });
        expect(res.status).toBe(422);
        const text = await res.text();
        expect(text).not.toContain(stranger);
        expect(text).not.toContain(BOB);
      }
      expect(h.database.count("messaging_conversations")).toBe(0);
    });
  });

  describe("POST /conversations, refusals", () => {
    it.each([
      ["no kind", { userId: BOB }],
      ["an unknown kind", { kind: "channel", userIds: [BOB] }],
      ["direct without a user", { kind: "direct" }],
      ["direct with a malformed user", { kind: "direct", userId: "not a user id" }],
      ["group without a list", { kind: "group" }],
      ["group with a malformed id", { kind: "group", userIds: [BOB, 7] }],
      ["an array", [1]],
    ])("answers 422 for %s", async (_label, body) => {
      const res = await h.call("POST", path(), ALICE, body);
      expect(res.status).toBe(422);
      expect((await json<ErrorBody>(res)).error.code).toBe("validation_failed");
    });

    it("answers 404 to a caller who is not a member of the workspace", async () => {
      expect((await h.call("POST", path(), CAROL, { kind: "direct", userId: BOB })).status).toBe(404);
      expect((await h.call("GET", path(), CAROL)).status).toBe(404);
    });

    it("needs a session, and refuses an API key", async () => {
      expect((await h.call("POST", path(), null, { kind: "direct", userId: BOB })).status).toBe(401);
      expect((await h.call("POST", path(), "sp_key", { kind: "direct", userId: BOB }, "service_principal")).status).toBe(403);
    });

    it("carries no title column anywhere", () => {
      const columns = (table: string) =>
        (h.database.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map(
          (c) => c.name,
        );
      expect(columns("messaging_conversations")).toEqual(["id", "org_id", "kind", "created_by", "created_at"]);
      expect(columns("messaging_conversation_members")).toEqual([
        "conversation_id",
        "user_id",
        "role",
        "joined_at",
        "left_at",
      ]);
    });
  });

  // ── Reading ───────────────────────────────────────────────

  describe("GET /conversations and GET /conversations/{cnv}", () => {
    it("lists the caller's conversations with their current members, and nobody else's", async () => {
      const ab = await openDirect(h, ALICE, BOB);
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const daveErin = await openDirect(h, DAVE, ERIN);

      const mine = await json<Envelope<ListConversationsResponse>>(await h.call("GET", path(), ALICE));
      expect(mine.data.conversations.map((c) => c.id).sort()).toEqual([ab, group].sort());
      expect(ids(mine.data.conversations.find((c) => c.id === group)!)).toEqual([ALICE, BOB, DAVE].sort());

      const daves = await json<Envelope<ListConversationsResponse>>(await h.call("GET", path(), DAVE));
      expect(daves.data.conversations.map((c) => c.id).sort()).toEqual([group, daveErin].sort());

      const erins = await json<Envelope<ListConversationsResponse>>(await h.call("GET", path(), ERIN));
      expect(erins.data.conversations.map((c) => c.id)).toEqual([daveErin]);
    });

    it("does not list a workspace's conversations through another workspace", async () => {
      h.directory.add(ORG_B, ALICE);
      await openDirect(h, ALICE, BOB);
      const elsewhere = await json<Envelope<ListConversationsResponse>>(await h.call("GET", path(ORG_B_PUBLIC), ALICE));
      expect(elsewhere.data.conversations).toEqual([]);
    });

    it("pages, newest first, without repeating or skipping", async () => {
      const created: string[] = [];
      for (let i = 0; i < 5; i++) created.push(await createGroup(h, ALICE, [BOB]));

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: Response = await h.call("GET", `${path()}?limit=2${cursor ? `&cursor=${cursor}` : ""}`, ALICE);
        expect(res.status).toBe(200);
        const body = await json<Envelope<ListConversationsResponse>>(res);
        expect(body.data.conversations.length).toBeLessThanOrEqual(2);
        seen.push(...body.data.conversations.map((c) => c.id));
        cursor = body.meta.cursor;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(3);
      expect([...seen].sort()).toEqual([...created].sort());
      expect(new Set(seen).size).toBe(5);
    });

    it("refuses a bad limit or cursor", async () => {
      for (const query of ["limit=0", "limit=101", "limit=x", "cursor=!!!", "cursor=bm90IGEgY3Vyc29y"]) {
        expect((await h.call("GET", `${path()}?${query}`, ALICE)).status).toBe(422);
      }
    });

    it("answers 404 for a conversation the caller is not in, exactly as for one that does not exist", async () => {
      const ab = await openDirect(h, ALICE, BOB);
      const outsider = await h.call("GET", one(ab), DAVE);
      const missing = await h.call("GET", one(`cnv_${"0".repeat(32)}`), DAVE);
      const malformed = await h.call("GET", one("cnv_nope"), DAVE);
      expect([outsider.status, missing.status, malformed.status]).toEqual([404, 404, 404]);
      expect(await outsider.json()).toEqual(await missing.json());
    });

    it("answers 404 for a conversation reached through the wrong workspace", async () => {
      h.directory.add(ORG_B, ALICE);
      const ab = await openDirect(h, ALICE, BOB);
      expect((await h.call("GET", one(ab, ORG_B_PUBLIC), ALICE)).status).toBe(404);
    });
  });

  // ── Membership ────────────────────────────────────────────

  describe("PUT /conversations/{cnv}/members", () => {
    it("lets the admin add and remove members", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      const res = await h.call("PUT", members(group), ALICE, { add: [DAVE, ERIN], remove: [BOB] });
      expect(res.status).toBe(200);
      const { conversation } = (await json<Envelope<ConversationResponse>>(res)).data;
      expect(ids(conversation)).toEqual([ALICE, DAVE, ERIN].sort());
      expect(roles(conversation)[DAVE]).toBe("member");

      // Bob is out: the conversation is 404 for him and gone from his list.
      expect((await h.call("GET", one(group), BOB)).status).toBe(404);
      const bobs = await json<Envelope<ListConversationsResponse>>(await h.call("GET", path(), BOB));
      expect(bobs.data.conversations).toEqual([]);
      // His row stays, with left_at set.
      expect(h.database.count("messaging_conversation_members", `user_id = '${BOB}' AND left_at IS NOT NULL`)).toBe(1);
    });

    it("records who was added and removed in the audit trail, and nothing else", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      await h.call("PUT", members(group), ALICE, { add: [DAVE], remove: [BOB] });
      const events = h.database.db
        .prepare("SELECT type, payload FROM events_event_log WHERE type LIKE 'conversation.%' ORDER BY type")
        .all() as Array<{ type: string; payload: string }>;
      expect(events.map((e) => e.type)).toEqual([
        "conversation.created",
        "conversation.member_added",
        "conversation.member_removed",
      ]);
      expect(JSON.parse(events[1]!.payload)).toEqual({ conversationId: group, userIds: [DAVE], memberCount: 2 });
      expect(JSON.parse(events[2]!.payload)).toMatchObject({ conversationId: group, userIds: [BOB], left: false });
    });

    it("does not let a member who is not an admin add or remove anyone else", async () => {
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const add = await h.call("PUT", members(group), BOB, { add: [ERIN] });
      const remove = await h.call("PUT", members(group), BOB, { remove: [DAVE] });
      expect([add.status, remove.status]).toEqual([403, 403]);
      expect((await json<ErrorBody>(add)).error.code).toBe("forbidden");
      expect(ids(await get(h, ALICE, group))).toEqual([ALICE, BOB, DAVE].sort());
    });

    it("lets any member remove themselves", async () => {
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const res = await h.call("PUT", members(group), BOB, { remove: [BOB] });
      expect(res.status).toBe(200);
      expect(ids((await json<Envelope<ConversationResponse>>(res)).data.conversation)).toEqual([ALICE, DAVE].sort());
      expect((await h.call("GET", one(group), BOB)).status).toBe(404);
    });

    it("makes the longest-standing member admin when the last admin leaves", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      await h.call("PUT", members(group), ALICE, { add: [DAVE] });
      const res = await h.call("PUT", members(group), ALICE, { remove: [ALICE] });
      expect(res.status).toBe(200);
      const conversation = await get(h, BOB, group);
      expect(roles(conversation)).toEqual({ [BOB]: "admin", [DAVE]: "member" });
      // And the new admin can administer.
      expect((await h.call("PUT", members(group), BOB, { add: [ERIN] })).status).toBe(200);
    });

    it("lets an admin add people and leave in one call", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      const res = await h.call("PUT", members(group), ALICE, { add: [DAVE], remove: [ALICE] });
      expect(res.status).toBe(200);
      expect(ids(await get(h, BOB, group))).toEqual([BOB, DAVE].sort());
    });

    it("adds someone back after they left, as an ordinary member with a new joined_at", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      const before = (await get(h, ALICE, group)).members.find((m) => m.userId === BOB)!.joinedAt;
      await h.call("PUT", members(group), ALICE, { remove: [BOB] });
      await new Promise((done) => setTimeout(done, 5));
      await h.call("PUT", members(group), ALICE, { add: [BOB] });
      const bob = (await get(h, ALICE, group)).members.find((m) => m.userId === BOB)!;
      expect(bob.role).toBe("member");
      expect(bob.joinedAt > before).toBe(true);
      expect(h.database.count("messaging_conversation_members", `user_id = '${BOB}'`)).toBe(1);
    });

    it("is a no-op to add a current member or remove someone who is not one", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      const res = await h.call("PUT", members(group), ALICE, { add: [BOB], remove: [DAVE] });
      expect(res.status).toBe(200);
      expect(ids(await get(h, ALICE, group))).toEqual([ALICE, BOB].sort());
      expect(h.database.count("events_event_log", "type LIKE 'conversation.member_%'")).toBe(0);
    });

    it("only adds active members of the workspace", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      for (const stranger of [CAROL, NOBODY]) {
        const res = await h.call("PUT", members(group), ALICE, { add: [DAVE, stranger] });
        expect(res.status).toBe(422);
        expect(await res.text()).not.toContain(stranger);
      }
      expect(ids(await get(h, ALICE, group))).toEqual([ALICE, BOB].sort());
    });

    it("holds the member limit, and lets an admin swap at the limit", async () => {
      const crowd = Array.from({ length: 101 }, (_, i) => `usr_${String(i).padStart(32, "0")}`);
      for (const user of crowd) h.directory.add(ORG_A, user);
      const group = await createGroup(h, ALICE, crowd.slice(0, 99));

      const over = await h.call("PUT", members(group), ALICE, { add: [crowd[99]!] });
      expect(over.status).toBe(409);
      expect((await json<ErrorBody>(over)).error.code).toBe("conversation_full");

      const swap = await h.call("PUT", members(group), ALICE, { add: [crowd[99]!], remove: [crowd[0]!] });
      expect(swap.status).toBe(200);
      expect((await json<Envelope<ConversationResponse>>(swap)).data.conversation.members).toHaveLength(100);
    });

    it("never changes a direct conversation", async () => {
      const direct = await openDirect(h, ALICE, BOB);
      for (const body of [{ add: [DAVE] }, { remove: [BOB] }, { remove: [ALICE] }]) {
        const res = await h.call("PUT", members(direct), ALICE, body);
        expect(res.status).toBe(409);
        expect((await json<ErrorBody>(res)).error.code).toBe("direct_conversation_immutable");
      }
      expect(ids(await get(h, ALICE, direct))).toEqual([ALICE, BOB].sort());
    });

    it("answers 404 to someone who is not in the conversation, whatever they ask for", async () => {
      const group = await createGroup(h, ALICE, [BOB]);
      for (const body of [{ add: [ERIN] }, { remove: [BOB] }, { remove: [DAVE] }, { add: [NOBODY] }]) {
        expect((await h.call("PUT", members(group), DAVE, body)).status).toBe(404);
      }
      expect(ids(await get(h, ALICE, group))).toEqual([ALICE, BOB].sort());
    });

    it.each([
      ["nothing to do", {}],
      ["empty lists", { add: [], remove: [] }],
      ["the same id in both", { add: [DAVE], remove: [DAVE] }],
      ["a malformed id", { add: ["not an id"] }],
      ["a list that is not one", { add: DAVE }],
    ])("answers 422 for %s", async (_label, body) => {
      const group = await createGroup(h, ALICE, [BOB]);
      expect((await h.call("PUT", members(group), ALICE, body)).status).toBe(422);
    });

    it("keeps two admins' racing changes inside the limit and consistent", async () => {
      h.close();
      h = createHarness({ jitter: true });
      const crowd = Array.from({ length: 110 }, (_, i) => `usr_${String(i).padStart(32, "0")}`);
      for (const user of crowd) h.directory.add(ORG_A, user);
      const group = await createGroup(h, ALICE, crowd.slice(0, 94)); // 95 members
      // Eight adds of two people each, all at once: room for only five more people.
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          h.call("PUT", members(group), ALICE, { add: [crowd[94 + 2 * i]!, crowd[95 + 2 * i]!] }),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 200)).toHaveLength(2);
      expect(statuses.filter((s) => s === 409)).toHaveLength(6);
      // Whole pairs or nothing: 95 + 2 + 2.
      expect(h.database.count("messaging_conversation_members", "left_at IS NULL")).toBe(99);
    });
  });
});
