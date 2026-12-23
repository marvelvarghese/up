// up-groups GR-1: a group's admins make other members admins and plain
// members again. The server keeps the roles and nothing about the group.
import type { ConversationResponse, PublicConversation } from "@saas/contracts/messaging";
import { ALICE, BOB, CAROL, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, createGroup, createHarness, json, openDirect, type Harness } from "./helpers";

interface Envelope<T> {
  data: T;
}
interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown> };
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const NOBODY = `usr_${"dead".padStart(32, "0")}`;

const one = (id: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/conversations/${id}`;
const rolesPath = (id: string, org = ORG_A_PUBLIC) => `${one(id, org)}/roles`;
const membersPath = (id: string) => `${one(id)}/members`;

const roles = (conversation: PublicConversation): Record<string, string> =>
  Object.fromEntries(conversation.members.map((m) => [m.userId, m.role]));

async function current(h: Harness, user: string, id: string): Promise<Record<string, string>> {
  const res = await h.call("GET", one(id), user);
  if (res.status !== 200) throw new Error(`get: ${res.status}`);
  return roles((await json<Envelope<ConversationResponse>>(res)).data.conversation);
}

describe("PUT /conversations/{cnv}/roles (GR-1)", () => {
  let h: Harness;
  let group: string;

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, CAROL).add(ORG_A, DAVE);
    group = await createGroup(h, ALICE, [BOB, CAROL]);
  });

  afterEach(() => {
    h.close();
  });

  it("lets an admin make a member an admin, and take the role away again", async () => {
    const promote = await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB] });
    expect(promote.status).toBe(200);
    expect(roles((await json<Envelope<ConversationResponse>>(promote)).data.conversation)).toEqual({
      [ALICE]: "admin",
      [BOB]: "admin",
      [CAROL]: "member",
    });
    // The new admin administers: adds a member, and can unmake the first admin.
    expect((await h.call("PUT", membersPath(group), BOB, { add: [DAVE] })).status).toBe(200);
    const demote = await h.call("PUT", rolesPath(group), BOB, { demote: [ALICE] });
    expect(demote.status).toBe(200);
    expect(await current(h, CAROL, group)).toEqual({ [ALICE]: "member", [BOB]: "admin", [CAROL]: "member", [DAVE]: "member" });
    // And the former admin no longer can.
    expect((await h.call("PUT", rolesPath(group), ALICE, { promote: [CAROL] })).status).toBe(403);
  });

  it("refuses a member who is not an admin", async () => {
    const res = await h.call("PUT", rolesPath(group), BOB, { promote: [BOB] });
    expect(res.status).toBe(403);
    expect((await json<ErrorBody>(res)).error.code).toBe("forbidden");
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "admin", [BOB]: "member", [CAROL]: "member" });
  });

  it("does not let the last admin step down without naming another", async () => {
    const alone = await h.call("PUT", rolesPath(group), ALICE, { demote: [ALICE] });
    expect(alone.status).toBe(409);
    expect((await json<ErrorBody>(alone)).error.code).toBe("last_admin");
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "admin", [BOB]: "member", [CAROL]: "member" });

    const handOver = await h.call("PUT", rolesPath(group), ALICE, { promote: [CAROL], demote: [ALICE] });
    expect(handOver.status).toBe(200);
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "member", [BOB]: "member", [CAROL]: "admin" });
  });

  it("does not let admins unmake every admin at once", async () => {
    await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB] });
    const res = await h.call("PUT", rolesPath(group), ALICE, { demote: [ALICE, BOB] });
    expect(res.status).toBe(409);
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "admin", [BOB]: "admin", [CAROL]: "member" });
  });

  it("lets one of two admins step down", async () => {
    await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB] });
    expect((await h.call("PUT", rolesPath(group), ALICE, { demote: [ALICE] })).status).toBe(200);
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "member", [BOB]: "admin", [CAROL]: "member" });
  });

  it("keeps an admin when two admins step down at the same moment", async () => {
    await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB] });
    const [a, b] = await Promise.all([
      h.call("PUT", rolesPath(group), ALICE, { demote: [ALICE] }),
      h.call("PUT", rolesPath(group), BOB, { demote: [BOB] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(Object.values(await current(h, CAROL, group)).filter((role) => role === "admin")).toHaveLength(1);
  });

  it("is a no-op to promote an admin or demote a plain member", async () => {
    const res = await h.call("PUT", rolesPath(group), ALICE, { promote: [ALICE], demote: [BOB] });
    expect(res.status).toBe(200);
    expect(await current(h, ALICE, group)).toEqual({ [ALICE]: "admin", [BOB]: "member", [CAROL]: "member" });
    const events = h.database.db.prepare("SELECT type FROM events_event_log WHERE type = 'conversation.roles_changed'").all();
    expect(events).toEqual([]);
  });

  it("only takes current members of the group", async () => {
    for (const id of [DAVE, NOBODY]) {
      const res = await h.call("PUT", rolesPath(group), ALICE, { promote: [id] });
      expect(res.status).toBe(422);
    }
    await h.call("PUT", membersPath(group), ALICE, { remove: [BOB] });
    expect((await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB] })).status).toBe(422);
    expect(h.database.count("messaging_conversation_members", `user_id = '${BOB}' AND role = 'admin'`)).toBe(0);
  });

  it("validates the body", async () => {
    for (const body of [{}, { promote: [] }, { promote: "x" }, { promote: [BOB], demote: [BOB] }, { promote: [BOB], name: "Team" }, { promote: ["bob"] }]) {
      expect((await h.call("PUT", rolesPath(group), ALICE, body)).status).toBe(422);
    }
  });

  it("answers 404 to someone outside the group or the workspace, and 409 for a direct conversation", async () => {
    expect((await h.call("PUT", rolesPath(group), DAVE, { promote: [DAVE] })).status).toBe(404);
    expect((await h.call("PUT", rolesPath(group, ORG_B_PUBLIC), ALICE, { promote: [BOB] })).status).toBe(404);
    const direct = await openDirect(h, ALICE, BOB);
    const res = await h.call("PUT", rolesPath(direct), ALICE, { promote: [BOB] });
    expect(res.status).toBe(409);
    expect((await json<ErrorBody>(res)).error.code).toBe("direct_conversation_immutable");
  });

  it("records who became and stopped being an admin in the audit trail, and nothing else", async () => {
    await h.call("PUT", rolesPath(group), ALICE, { promote: [BOB], demote: [ALICE] });
    const events = h.database.db
      .prepare("SELECT payload FROM events_event_log WHERE type = 'conversation.roles_changed'")
      .all() as Array<{ payload: string }>;
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.payload)).toEqual({ conversationId: group, promoted: [BOB], demoted: [ALICE] });
  });

  it("still promotes the longest-standing member when an older client's last admin just leaves", async () => {
    expect((await h.call("PUT", membersPath(group), ALICE, { remove: [ALICE] })).status).toBe(200);
    expect(await current(h, BOB, group)).toEqual({ [BOB]: "admin", [CAROL]: "member" });
  });
});
