// up-groups GR-3: a group's invite link. An admin makes, reads, resets and
// removes it; a member of the workspace joins with its token; anyone else is
// refused. The server keeps a random token and nothing about the group.
import type { ConversationInviteResponse, ConversationResponse } from "@saas/contracts/messaging";
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingAccountRepository } from "@saas/db/messaging";
import { ALICE, BOB, CAROL, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, createGroup, createHarness, json, openDirect, type Harness } from "./helpers";

interface Envelope<T> {
  data: T;
}
interface ErrorBody {
  error: { code: string };
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const one = (id: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/conversations/${id}`;
const invitePath = (id: string, org = ORG_A_PUBLIC) => `${one(id, org)}/invite`;
const joinPath = (id: string, org = ORG_A_PUBLIC) => `${one(id, org)}/join`;
const membersPath = (id: string) => `${one(id)}/members`;
const WRONG = "f".repeat(22);

describe("group invite links (GR-3)", () => {
  let h: Harness;
  let group: string;

  const rows = () => h.database.db.prepare("SELECT * FROM messaging_conversation_invites").all() as Array<Record<string, unknown>>;

  async function makeLink(by = ALICE, id = group): Promise<string> {
    const res = await h.call("PUT", invitePath(id), by);
    if (res.status !== 200) throw new Error(`invite: ${res.status}`);
    return (await json<Envelope<ConversationInviteResponse>>(res)).data.invite.token;
  }

  async function memberIds(as: string, id = group): Promise<string[]> {
    const res = await h.call("GET", one(id), as);
    return (await json<Envelope<ConversationResponse>>(res)).data.conversation.members.map((m) => m.userId).sort();
  }

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, CAROL).add(ORG_A, DAVE);
    group = await createGroup(h, ALICE, [BOB]);
  });

  afterEach(() => {
    h.close();
  });

  it("has no link until an admin makes one, and then any admin can read it", async () => {
    const none = await h.call("GET", invitePath(group), ALICE);
    expect(none.status).toBe(200);
    expect((await json<Envelope<{ invite: null }>>(none)).data.invite).toBeNull();
    const token = await makeLink();
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const read = await json<Envelope<ConversationInviteResponse>>(await h.call("GET", invitePath(group), ALICE));
    expect(read.data.invite).toMatchObject({ conversationId: group, token, createdBy: ALICE });

    // Another admin reads the same link; a plain member cannot read, make or remove it.
    await h.call("PUT", `${one(group)}/roles`, ALICE, { promote: [BOB] });
    expect((await json<Envelope<ConversationInviteResponse>>(await h.call("GET", invitePath(group), BOB))).data.invite.token).toBe(token);
    await h.call("PUT", `${one(group)}/roles`, ALICE, { demote: [BOB] });
    for (const method of ["GET", "PUT", "DELETE"]) {
      const res = await h.call(method, invitePath(group), BOB);
      expect(res.status).toBe(403);
    }
    expect(rows()).toHaveLength(1);
  });

  it("stores the token, who made it and when, and nothing else", async () => {
    const token = await makeLink();
    expect(rows()).toEqual([
      { conversation_id: expect.any(String), org_id: ORG_A, token, created_by: ALICE, created_at: expect.stringMatching(/^\d{4}-/) },
    ]);
  });

  it("lets a member of the workspace join with the token, as a plain member", async () => {
    const token = await makeLink();
    const res = await h.call("POST", joinPath(group), CAROL, { token });
    expect(res.status).toBe(201);
    const { conversation } = (await json<Envelope<ConversationResponse>>(res)).data;
    expect(conversation.members.find((m) => m.userId === CAROL)?.role).toBe("member");
    expect(await memberIds(CAROL)).toEqual([ALICE, BOB, CAROL].sort());

    // Again: already in, nothing changes.
    const again = await h.call("POST", joinPath(group), CAROL, { token });
    expect(again.status).toBe(200);
    expect(await memberIds(ALICE)).toEqual([ALICE, BOB, CAROL].sort());

    const events = h.database.db
      .prepare("SELECT payload FROM events_event_log WHERE type = 'conversation.member_added'")
      .all() as Array<{ payload: string }>;
    expect(events.map((e) => JSON.parse(e.payload))).toEqual([{ conversationId: group, userIds: [CAROL], memberCount: 3, via: "invite_link" }]);
  });

  it("refuses a wrong token, a group without a link and a group that does not exist with the same 404", async () => {
    const other = await createGroup(h, ALICE, [BOB]);
    const token = await makeLink();
    const answers = await Promise.all([
      h.call("POST", joinPath(group), CAROL, { token: WRONG }),
      h.call("POST", joinPath(other), CAROL, { token }),
      h.call("POST", joinPath(`cnv_${"0".repeat(32)}`), CAROL, { token }),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect((await json<ErrorBody>(res)).error.code).toBe("not_found");
    }
    expect(await memberIds(ALICE)).toEqual([ALICE, BOB].sort());
    expect(await memberIds(ALICE, other)).toEqual([ALICE, BOB].sort());
  });

  it("refuses anyone who is not a member of the workspace, with the right token too", async () => {
    const token = await makeLink();
    const stranger = `usr_${"5712".padStart(32, "0")}`;
    expect((await h.call("POST", joinPath(group), stranger, { token })).status).toBe(404);
    // Someone removed from the workspace after the link was made.
    h.directory.remove(ORG_A, DAVE);
    expect((await h.call("POST", joinPath(group), DAVE, { token })).status).toBe(404);
    // And the link does not work through another workspace.
    expect((await h.call("POST", joinPath(group, ORG_B_PUBLIC), CAROL, { token })).status).toBe(404);
    expect(await memberIds(ALICE)).toEqual([ALICE, BOB].sort());
  });

  it("stops the old link when an admin resets it, and every link when it is turned off", async () => {
    const first = await makeLink();
    const second = await makeLink();
    expect(second).not.toBe(first);
    expect((await h.call("POST", joinPath(group), CAROL, { token: first })).status).toBe(404);
    expect((await h.call("POST", joinPath(group), CAROL, { token: second })).status).toBe(201);

    expect((await h.call("DELETE", invitePath(group), ALICE)).status).toBe(200);
    expect(rows()).toEqual([]);
    expect((await h.call("POST", joinPath(group), DAVE, { token: second })).status).toBe(404);
    expect((await json<Envelope<{ invite: null }>>(await h.call("GET", invitePath(group), ALICE))).data.invite).toBeNull();
    // Turning off a link that is off is not an error.
    expect((await h.call("DELETE", invitePath(group), ALICE)).status).toBe(200);
  });

  it("lets someone who left or was removed come back with a live link, and not with a reset one", async () => {
    const token = await makeLink();
    await h.call("POST", joinPath(group), CAROL, { token });
    await h.call("PUT", membersPath(group), ALICE, { remove: [CAROL] });
    expect((await h.call("GET", one(group), CAROL)).status).toBe(404);
    expect((await h.call("POST", joinPath(group), CAROL, { token })).status).toBe(201);

    await h.call("PUT", membersPath(group), ALICE, { remove: [CAROL] });
    await makeLink();
    expect((await h.call("POST", joinPath(group), CAROL, { token })).status).toBe(404);
  });

  it("holds the member limit", async () => {
    const extra = Array.from({ length: MESSAGING_LIMITS.maxConversationMembers - 2 }, (_, i) => `usr_${(0xf000 + i).toString(16).padStart(32, "0")}`);
    for (const id of extra) h.directory.add(ORG_A, id);
    expect((await h.call("PUT", membersPath(group), ALICE, { add: extra })).status).toBe(200);
    const token = await makeLink();
    const res = await h.call("POST", joinPath(group), CAROL, { token });
    expect(res.status).toBe(409);
    expect((await json<ErrorBody>(res)).error.code).toBe("conversation_full");
  });

  it("validates the token's shape, and has no link for a direct conversation", async () => {
    for (const body of [{}, { token: "abc" }, { token: 7 }, { token: "!".repeat(22) }, { token: "a".repeat(64) }]) {
      expect((await h.call("POST", joinPath(group), CAROL, body)).status).toBe(422);
    }
    const direct = await openDirect(h, ALICE, BOB);
    expect((await h.call("PUT", invitePath(direct), ALICE)).status).toBe(409);
    expect((await h.call("POST", joinPath(direct), CAROL, { token: WRONG })).status).toBe(404);
  });

  it("answers 404 to someone outside the group who asks for its link", async () => {
    await makeLink();
    for (const method of ["GET", "PUT", "DELETE"]) expect((await h.call(method, invitePath(group), CAROL)).status).toBe(404);
  });

  it("deletes the links a member made when their account is deleted", async () => {
    await makeLink();
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      await createMessagingAccountRepository(executor).purge(ALICE);
    } finally {
      await executor.dispose();
    }
    expect(rows()).toEqual([]);
  });

  it("still deletes an account while the table is not there yet (the Worker live before migration 380)", async () => {
    h.database.db.exec("DROP TABLE messaging_conversation_invites");
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      const counts = await createMessagingAccountRepository(executor).purge(ALICE);
      expect(counts.conversationMemberships).toBeGreaterThan(0);
    } finally {
      await executor.dispose();
    }
    const left = h.database.db.prepare("SELECT 1 FROM messaging_conversation_members WHERE user_id = ?").all(ALICE);
    expect(left).toEqual([]);
    // And the new routes say so themselves; nothing else reads the table.
    expect((await h.call("GET", invitePath(group), BOB)).status).toBeGreaterThanOrEqual(400);
  });
});
