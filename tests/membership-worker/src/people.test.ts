/**
 * People (up-messenger UP-6), end to end: the directory, invitations that
 * reach the person they are for, leaving, and the plan limits behind them.
 *
 * Every request goes through the real api-edge entry to the real identity,
 * membership and billing routers and the real policy engine, on one real
 * SQLite database (see ./people-harness.ts). Nothing here is a fake repository.
 */

import { parseJoinFragment } from "@saas/contracts/people";
import {
  createStack,
  callMembership,
  json,
  uuidOf,
  publicIdOf,
  CONSOLE_ORIGIN,
  type Stack,
  type Person,
} from "./people-harness";

interface DirectoryBody {
  data: { members: { userId: string; displayName: string; email: string; role: string; joinedAt: string }[] };
  meta: { cursor: string | null };
}
interface MineBody {
  data: {
    invitations: {
      id: string;
      organization: { id: string; name: string };
      role: string;
      invitedBy: { displayName: string };
      expiresAt: string;
    }[];
  };
}
interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown> };
}

let stack: Stack;
let owner: Person;
let org: string;

beforeEach(async () => {
  stack = createStack();
  owner = await stack.signIn("olive@up.test", "Olive Owner");
  org = await stack.createWorkspace(owner, "Hill Walkers");
});

afterEach(() => stack.close());

const directory = (who: Person, orgId = org, query = "") =>
  stack.api("GET", `/v1/organizations/${orgId}/directory${query}`, who.token);
const mine = (who: Person) => stack.api("GET", "/v1/invitations/mine", who.token);
const accept = (who: Person, id: string) => stack.api("POST", `/v1/invitations/${id}/accept`, who.token);
const decline = (who: Person, id: string) => stack.api("POST", `/v1/invitations/${id}/decline`, who.token);
const leave = (who: Person, orgId = org) => stack.api("DELETE", `/v1/organizations/${orgId}/members/me`, who.token);

// ── The directory ───────────────────────────────────────────

describe("GET /v1/organizations/{org}/directory", () => {
  it.each(["owner", "admin", "builder", "viewer", "billing_admin"])("a %s can read it", async (role) => {
    const member =
      role === "owner" ? owner : await stack.addMember(owner, org, `${role}@up.test`, role, `Person ${role}`);
    const response = await directory(member);
    expect(response.status).toBe(200);
    const body = await json<DirectoryBody>(response);
    expect(body.data.members.map((m) => m.userId)).toContain(member.userId);
    expect(body.data.members.find((m) => m.userId === member.userId)!.role).toBe(role);
  });

  it("lists every member with id, name, email, role and join time, sorted by display name", async () => {
    const zed = await stack.addMember(owner, org, "zed@up.test", "viewer", "zed Zebra");
    const amy = await stack.addMember(owner, org, "amy@up.test", "admin", "Amy Adams");
    const body = await json<DirectoryBody>(await directory(zed));
    expect(body.data.members.map((m) => m.displayName)).toEqual(["Amy Adams", "Olive Owner", "zed Zebra"]);
    expect(body.data.members[0]).toEqual({
      userId: amy.userId,
      displayName: "Amy Adams",
      email: "amy@up.test",
      role: "admin",
      joinedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      about: "",
      photo: null,
    });
    expect(body.meta.cursor).toBeNull();
  });

  it("falls back to the email's local part when a person has set no name", async () => {
    const nameless = await stack.addMember(owner, org, "Sam.Field@up.test");
    const body = await json<DirectoryBody>(await directory(owner));
    expect(body.data.members.find((m) => m.userId === nameless.userId)!.displayName).toBe("Sam.Field");
  });

  it("shows a display name as soon as the person sets it through the profile route", async () => {
    const sam = await stack.addMember(owner, org, "sam@up.test");
    const patched = await stack.api("PATCH", "/v1/auth/profile", sam.token, { displayName: "  Samira  " });
    expect(patched.status).toBe(200);
    const body = await json<DirectoryBody>(await directory(owner));
    expect(body.data.members.find((m) => m.userId === sam.userId)!.displayName).toBe("Samira");
  });

  it("answers a non-member exactly as it answers for a workspace that does not exist", async () => {
    const stranger = await stack.signIn("stranger@up.test");
    const real = await directory(stranger);
    const missing = await directory(stranger, "org_00000000000040008000000000000000");
    expect(real.status).toBe(404);
    expect(missing.status).toBe(404);
    const a = await json<ErrorBody>(real);
    const b = await json<ErrorBody>(missing);
    expect({ code: a.error.code, message: a.error.message }).toEqual({ code: b.error.code, message: b.error.message });
  });

  it("keeps workspaces apart: another workspace's member is absent, and cannot read this one", async () => {
    const other = await stack.signIn("other@up.test", "Other Owner");
    const otherOrg = await stack.createWorkspace(other, "Book Club");
    const theirs = await stack.addMember(other, otherOrg, "reader@up.test", "viewer", "Reader");

    const here = await json<DirectoryBody>(await directory(owner));
    expect(here.data.members.map((m) => m.userId)).toEqual([owner.userId]);
    expect((await directory(theirs)).status).toBe(404);
    expect((await directory(owner, otherOrg)).status).toBe(404);
  });

  it("resolves every name with one call to identity, whatever the size of the workspace", async () => {
    // Forty more people, written straight to the tables (a sign-in each would
    // only slow the test down).
    const orgUuid = uuidOf(org);
    for (let i = 0; i < 40; i++) {
      const uuid = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const subject = publicIdOf("usr", uuid);
      stack.database.run(
        "INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, ?, ?, ?)",
        uuid, `p${i}@up.test`, `p${i}@up.test`, `Person ${String(i).padStart(2, "0")}`,
      );
      stack.database.run(
        "INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')",
        `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`, orgUuid, subject,
      );
      stack.database.run(
        "INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'user', 'viewer', 'organization')",
        `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`, orgUuid, subject,
      );
    }
    stack.identityLookups.length = 0;
    const body = await json<DirectoryBody>(await directory(owner));
    expect(body.data.members).toHaveLength(41);
    expect(stack.identityLookups).toHaveLength(1);
    expect(stack.identityLookups[0]!.userIds).toHaveLength(41);
  });

  it("holds a full workspace of 150 on D1's hundred-parameter limit, and pages it", async () => {
    const orgUuid = uuidOf(org);
    for (let i = 0; i < 149; i++) {
      const uuid = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      stack.database.run(
        "INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, ?, ?, ?)",
        uuid, `q${i}@up.test`, `q${i}@up.test`, `Q ${String(i).padStart(3, "0")}`,
      );
      stack.database.run(
        "INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')",
        `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`, orgUuid, publicIdOf("usr", uuid),
      );
    }
    const first = await json<DirectoryBody>(await directory(owner));
    expect(first.data.members).toHaveLength(100);
    expect(first.meta.cursor).not.toBeNull();
    const second = await json<DirectoryBody>(
      await directory(owner, org, `?cursor=${encodeURIComponent(first.meta.cursor!)}`),
    );
    expect(second.data.members).toHaveLength(50);
    expect(second.meta.cursor).toBeNull();
    const ids = new Set([...first.data.members, ...second.data.members].map((m) => m.userId));
    expect(ids.size).toBe(150);
    expect((await directory(owner, org, "?limit=0")).status).toBe(422);
    expect((await directory(owner, org, "?cursor=nonsense")).status).toBe(422);
  });

  it("refuses an API key, and answers 503 rather than a nameless list when identity is unreachable", async () => {
    const asKey = await callMembership(stack.membershipEnv, "GET", `/v1/organizations/${org}/directory`, {
      id: "sp_00000000000040008000000000000001",
      type: "service_principal",
    });
    expect(asKey.status).toBe(403);

    delete stack.membershipEnv.IDENTITY_WORKER;
    expect((await directory(owner)).status).toBe(503);
  });

  it("is not reachable without a session, and the batch lookup behind it is not routed by the edge", async () => {
    expect((await stack.api("GET", `/v1/organizations/${org}/directory`)).status).toBe(401);
    const internal = await stack.api("POST", "/v1/internal/identity/users/batch", owner.token, { userIds: [owner.userId] }, {
      "x-internal-caller": "membership-worker",
    });
    expect(internal.status).toBe(404);
  });

  it("ignores identity headers a browser sends: the edge sets them from the session", async () => {
    const stranger = await stack.signIn("mallory@up.test");
    const forged = await stack.api("GET", `/v1/organizations/${org}/directory`, stranger.token, undefined, {
      "x-actor-subject-id": owner.userId,
      "x-actor-subject-type": "user",
      "x-actor-email": owner.email,
    });
    expect(forged.status).toBe(404);
  });

  it("leaves the admin's member list as it was: owners and admins only", async () => {
    const viewer = await stack.addMember(owner, org, "v@up.test");
    expect((await stack.api("GET", `/v1/organizations/${org}/members`, viewer.token)).status).toBe(404);
    expect((await stack.api("GET", `/v1/organizations/${org}/members`, owner.token)).status).toBe(200);
  });
});

// ── Invitations addressed to me ─────────────────────────────

describe("GET /v1/invitations/mine", () => {
  it("shows a pending invitation to the invited address, with the workspace and who invited", async () => {
    const invitation = await stack.invite(owner, org, "ann@x.com", "viewer");
    const ann = await stack.signIn("ann@x.com");
    const response = await mine(ann);
    expect(response.status).toBe(200);
    const text = await response.clone().text();
    const body = await json<MineBody>(response);
    expect(body.data.invitations).toEqual([
      {
        id: invitation.id,
        organization: { id: org, name: "Hill Walkers" },
        role: "viewer",
        invitedBy: { displayName: "Olive Owner" },
        expiresAt: expect.stringMatching(/^\d{4}-/),
      },
    ]);
    // Never the token, nor anyone's email.
    expect(invitation.token).toMatch(/^[0-9a-f]{64}$/);
    expect(text).not.toContain(invitation.token!);
    expect(text).not.toContain("olive@up.test");
  });

  it("is invisible to anyone else: an invitation for a@x.com is not b@x.com's", async () => {
    const invitation = await stack.invite(owner, org, "a@x.com");
    const b = await stack.signIn("b@x.com");
    expect((await json<MineBody>(await mine(b))).data.invitations).toEqual([]);
    expect((await accept(b, invitation.id)).status).toBe(404);
    expect((await decline(b, invitation.id)).status).toBe(404);
    // And it is still there for a@x.com.
    const a = await stack.signIn("a@x.com");
    expect((await json<MineBody>(await mine(a))).data.invitations).toHaveLength(1);
  });

  it("matches the email whatever its case, on either side", async () => {
    await stack.invite(owner, org, "Mixed.Case@X.com");
    const lower = await stack.signIn("mixed.case@x.com");
    expect((await json<MineBody>(await mine(lower))).data.invitations).toHaveLength(1);

    await stack.invite(owner, org, "shout@x.com");
    const upper = await stack.signIn("SHOUT@X.COM");
    const list = (await json<MineBody>(await mine(upper))).data.invitations;
    expect(list).toHaveLength(1);
    expect((await accept(upper, list[0]!.id)).status).toBe(200);
  });

  it("gathers invitations across workspaces and drops expired, revoked, accepted and already-joined ones", async () => {
    const other = await stack.signIn("other@up.test", "Other Owner");
    const otherOrg = await stack.createWorkspace(other, "Book Club");
    const third = await stack.createWorkspace(other, "Choir");

    const here = await stack.invite(owner, org, "kai@x.com");
    const there = await stack.invite(other, otherOrg, "kai@x.com", "admin");
    const expired = await stack.invite(other, third, "kai@x.com");
    stack.database.run(
      "UPDATE membership_organization_invitations SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
      uuidOf(expired.id),
    );
    const kai = await stack.signIn("kai@x.com");
    let list = (await json<MineBody>(await mine(kai))).data.invitations;
    expect(list.map((i) => i.id).sort()).toEqual([here.id, there.id].sort());
    expect(list.find((i) => i.id === there.id)!.invitedBy.displayName).toBe("Other Owner");

    // Revoked by the admin.
    expect((await stack.api("DELETE", `/v1/organizations/${otherOrg}/invitations/${there.id}`, other.token)).status).toBe(200);
    // Accepted by Kai.
    expect((await accept(kai, here.id)).status).toBe(200);
    list = (await json<MineBody>(await mine(kai))).data.invitations;
    expect(list).toEqual([]);

    // A second invitation to a workspace Kai now belongs to is not shown.
    await stack.invite(owner, org, "kai@x.com", "admin");
    expect((await json<MineBody>(await mine(kai))).data.invitations).toEqual([]);
  });

  it("needs a signed-in person: no session is 401, an API key is 403", async () => {
    expect((await stack.api("GET", "/v1/invitations/mine")).status).toBe(401);
    const asKey = { id: "sp_00000000000040008000000000000001", type: "service_principal", email: "" };
    expect((await callMembership(stack.membershipEnv, "GET", "/v1/invitations/mine", asKey)).status).toBe(403);
    const someId = "inv_00000000000040008000000000000001";
    expect((await callMembership(stack.membershipEnv, "POST", `/v1/invitations/${someId}/accept`, asKey)).status).toBe(403);
    expect((await callMembership(stack.membershipEnv, "POST", `/v1/invitations/${someId}/decline`, asKey)).status).toBe(403);
  });
});

describe("POST /v1/invitations/{id}/accept", () => {
  it("makes the invited person a member with the invited role, with no token", async () => {
    const invitation = await stack.invite(owner, org, "new@x.com", "builder");
    const person = await stack.signIn("new@x.com", "Newcomer");
    const response = await accept(person, invitation.id);
    expect(response.status).toBe(200);
    const body = await json<{
      data: { invitation: { id: string; status: string }; organization: { id: string; name: string }; membership: { id: string; role: string; status: string } };
    }>(response);
    expect(body.data.invitation).toEqual({ id: invitation.id, status: "accepted" });
    expect(body.data.organization).toEqual({ id: org, name: "Hill Walkers" });
    expect(body.data.membership.role).toBe("builder");
    expect(body.data.membership.status).toBe("active");

    const listed = await json<DirectoryBody>(await directory(person));
    expect(listed.data.members.find((m) => m.userId === person.userId)!.role).toBe("builder");
    const events = stack.database.all<{ type: string; actor_id: string }>(
      "SELECT type, actor_id FROM events_event_log WHERE type = 'invite.accepted'",
    );
    expect(events).toEqual([{ type: "invite.accepted", actor_id: person.userId }]);
  });

  it("is idempotent: a second accept answers as the first did and changes nothing", async () => {
    const invitation = await stack.invite(owner, org, "twice@x.com");
    const person = await stack.signIn("twice@x.com");
    const first = await json<{ data: unknown }>(await accept(person, invitation.id));
    const again = await accept(person, invitation.id);
    expect(again.status).toBe(200);
    expect((await json<{ data: unknown }>(again)).data).toEqual(first.data);
    const [a, b] = await Promise.all([accept(person, invitation.id), accept(person, invitation.id)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      stack.database.all("SELECT 1 FROM membership_organization_members WHERE subject_id = ?", person.userId),
    ).toHaveLength(1);
    expect(
      stack.database.all(
        "SELECT 1 FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL",
        person.userId,
      ),
    ).toHaveLength(1);
  });

  it("two accepts at the same moment make one member", async () => {
    const invitation = await stack.invite(owner, org, "race@x.com");
    const person = await stack.signIn("race@x.com");
    const results = await Promise.all([accept(person, invitation.id), accept(person, invitation.id), accept(person, invitation.id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(
      stack.database.all("SELECT 1 FROM membership_organization_members WHERE subject_id = ?", person.userId),
    ).toHaveLength(1);
    expect(
      stack.database.all("SELECT 1 FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL", person.userId),
    ).toHaveLength(1);
  });

  it("refuses an expired invitation and says so to the person it was for", async () => {
    const invitation = await stack.invite(owner, org, "late@x.com");
    stack.database.run(
      "UPDATE membership_organization_invitations SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
      uuidOf(invitation.id),
    );
    const person = await stack.signIn("late@x.com");
    const response = await accept(person, invitation.id);
    expect(response.status).toBe(412);
    expect((await json<ErrorBody>(response)).error.details.reason).toBe("invitation_expired");
    expect((await directory(person)).status).toBe(404);
  });

  it("refuses a revoked invitation", async () => {
    const invitation = await stack.invite(owner, org, "gone@x.com");
    await stack.api("DELETE", `/v1/organizations/${org}/invitations/${invitation.id}`, owner.token);
    const person = await stack.signIn("gone@x.com");
    const response = await accept(person, invitation.id);
    expect(response.status).toBe(412);
    expect((await json<ErrorBody>(response)).error.details.reason).toBe("invitation_revoked");
    expect((await directory(person)).status).toBe(404);
  });

  it("an accepted invitation is spent: after leaving, it does not let the person back in", async () => {
    const invitation = await stack.invite(owner, org, "once@x.com");
    const person = await stack.signIn("once@x.com");
    expect((await accept(person, invitation.id)).status).toBe(200);
    expect((await leave(person)).status).toBe(200);
    const response = await accept(person, invitation.id);
    expect(response.status).toBe(412);
    expect((await json<ErrorBody>(response)).error.details.reason).toBe("invitation_used");
    expect((await directory(person)).status).toBe(404);
  });

  it("answers 404 for an id that is malformed or unknown", async () => {
    const person = await stack.signIn("x@x.com");
    expect((await accept(person, "not-an-id")).status).toBe(404);
    expect((await accept(person, "inv_00000000000040008000000000000009")).status).toBe(404);
  });

  it("does not spend an invitation on someone who is already a member", async () => {
    const person = await stack.addMember(owner, org, "in@x.com", "viewer");
    const second = await stack.invite(owner, org, "in@x.com", "admin");
    expect((await accept(person, second.id)).status).toBe(409);
    const row = stack.database.all<{ status: string }>(
      "SELECT status FROM membership_organization_invitations WHERE id = ?",
      uuidOf(second.id),
    );
    expect(row[0]!.status).toBe("pending");
    const listed = await json<DirectoryBody>(await directory(person));
    expect(listed.data.members.find((m) => m.userId === person.userId)!.role).toBe("viewer");
  });
});

describe("the token path still works", () => {
  it("the email carries a join link on the console origin, with the token in the fragment, and the token accepts", async () => {
    const invitation = await stack.invite(owner, org, "mail@x.com");
    const body = await json<{ data: { delivery?: unknown } }>(invitation.response);
    expect(body.data.delivery).toBeUndefined(); // prod: the token is not in the response

    const mail = stack.notifications.find((n) => n.templateKey === "invitation.created")!;
    expect(mail.recipient.address).toBe("mail@x.com");
    const link = mail.ephemeralTemplateData!.joinUrl as string;
    const url = new URL(link);
    expect(url.origin).toBe(CONSOLE_ORIGIN);
    expect(url.pathname).toBe("/join");
    expect(url.search).toBe(""); // nothing a server would receive or log
    const parsed = parseJoinFragment(url.hash)!;
    expect(parsed.orgId).toBe(org);
    expect(parsed.token).toMatch(/^[0-9a-f]{64}$/);
    // What is stored (templateData, the idempotency key) never holds the token.
    expect(JSON.stringify({ ...mail, ephemeralTemplateData: undefined })).not.toContain(parsed.token);
    expect(mail.templateData).toMatchObject({ orgName: "Hill Walkers", role: "viewer" });

    const person = await stack.signIn("mail@x.com");
    const accepted = await stack.api("POST", `/v1/organizations/${parsed.orgId}/invitations/accept`, person.token, {
      token: parsed.token,
    });
    expect(accepted.status).toBe(200);
    expect((await directory(person)).status).toBe(200);
  });

  it("the token of an invitation for a@x.com does not work for b@x.com", async () => {
    const invitation = await stack.invite(owner, org, "a@x.com");
    const b = await stack.signIn("b@x.com");
    const response = await stack.api("POST", `/v1/organizations/${org}/invitations/accept`, b.token, { token: invitation.token });
    expect(response.status).toBe(404);
  });

  it("with no console origin configured the email goes out without a link, and without the token", async () => {
    stack.close();
    stack = createStack({ consoleOrigin: null });
    owner = await stack.signIn("olive@up.test");
    org = await stack.createWorkspace(owner, "Hill Walkers");
    await stack.invite(owner, org, "nolink@x.com");
    const mail = stack.notifications.find((n) => n.templateKey === "invitation.created")!;
    expect(mail.ephemeralTemplateData).toBeUndefined();
  });

  it("on stage (debug delivery) the token is in the response and nothing is emailed", async () => {
    stack.close();
    stack = createStack({ debugDelivery: "true" });
    owner = await stack.signIn("olive@up.test");
    org = await stack.createWorkspace(owner, "Hill Walkers");
    const invitation = await stack.invite(owner, org, "stage@x.com");
    expect(invitation.token).toMatch(/^[0-9a-f]{64}$/);
    expect(stack.notifications.filter((n) => n.templateKey === "invitation.created")).toEqual([]);
  });
});

describe("POST /v1/invitations/{id}/decline", () => {
  it("removes the invitation, frees its seat, and is safe to repeat", async () => {
    const invitation = await stack.invite(owner, org, "no@x.com");
    const person = await stack.signIn("no@x.com");
    const response = await decline(person, invitation.id);
    expect(response.status).toBe(200);
    expect((await json<{ data: unknown }>(response)).data).toEqual({ invitation: { id: invitation.id, status: "declined" } });
    expect((await json<MineBody>(await mine(person))).data.invitations).toEqual([]);
    expect((await decline(person, invitation.id)).status).toBe(200);

    // Declined is not acceptable any more, by id or by token.
    expect((await accept(person, invitation.id)).status).toBe(412);
    const byToken = await stack.api("POST", `/v1/organizations/${org}/invitations/accept`, person.token, { token: invitation.token });
    expect(byToken.status).toBe(404);
    expect(
      stack.database.all<{ type: string; actor_id: string }>("SELECT type, actor_id FROM events_event_log WHERE type = 'invite.declined'"),
    ).toEqual([{ type: "invite.declined", actor_id: person.userId }]);
  });

  it("cannot undo an acceptance", async () => {
    const invitation = await stack.invite(owner, org, "yes@x.com");
    const person = await stack.signIn("yes@x.com");
    await accept(person, invitation.id);
    expect((await decline(person, invitation.id)).status).toBe(409);
    expect((await directory(person)).status).toBe(200);
  });
});

// ── Leaving ─────────────────────────────────────────────────

describe("DELETE /v1/organizations/{org}/members/me", () => {
  it.each(["admin", "builder", "viewer", "billing_admin"])("a %s can leave", async (role) => {
    const person = await stack.addMember(owner, org, `${role}@up.test`, role);
    const response = await leave(person);
    expect(response.status).toBe(200);
    const body = await json<{ data: { member: { subjectId: string; status: string; roles: unknown[] } } }>(response);
    expect(body.data.member).toMatchObject({ subjectId: person.userId, status: "removed", roles: [] });

    // Out of the directory, out of the workspace, every role revoked, and recorded.
    expect((await directory(person)).status).toBe(404);
    expect((await json<DirectoryBody>(await directory(owner))).data.members.map((m) => m.userId)).toEqual([owner.userId]);
    expect(
      stack.database.all("SELECT 1 FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL", person.userId),
    ).toEqual([]);
    const events = stack.database.all<{ actor_id: string; payload: string }>(
      "SELECT actor_id, payload FROM events_event_log WHERE type = 'membership.removed'",
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.actor_id).toBe(person.userId);
    expect(JSON.parse(events[0]!.payload)).toMatchObject({ previousRoles: [role], revokedRoleCount: 1, reason: "left" });
    // Leaving twice is leaving a workspace one is not in.
    expect((await leave(person)).status).toBe(404);
  });

  it("the last owner cannot leave", async () => {
    await stack.addMember(owner, org, "admin@up.test", "admin");
    const response = await leave(owner);
    expect(response.status).toBe(422);
    expect((await json<ErrorBody>(response)).error.details.reason).toBe("last_owner");
    expect((await directory(owner)).status).toBe(200);
  });

  it("an owner can leave once there is another, and of two owners leaving together one stays", async () => {
    const second = await stack.addMember(owner, org, "second@up.test", "owner");
    const [a, b] = await Promise.all([leave(owner), leave(second)]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
    const owners = stack.database.all(
      `SELECT 1 FROM membership_role_assignments ra
       JOIN membership_organization_members m ON m.org_id = ra.org_id AND m.subject_id = ra.subject_id
       WHERE ra.role = 'owner' AND ra.revoked_at IS NULL AND m.status = 'active'`,
    );
    expect(owners).toHaveLength(1);
  });

  it("someone who left can be invited back, by id or by token", async () => {
    const back = await stack.addMember(owner, org, "back@up.test", "viewer", "Back Again");
    await leave(back);
    const again = await stack.invite(owner, org, "back@up.test", "builder");
    expect((await json<MineBody>(await mine(back))).data.invitations.map((i) => i.id)).toEqual([again.id]);
    expect((await accept(back, again.id)).status).toBe(200);
    const listed = await json<DirectoryBody>(await directory(back));
    expect(listed.data.members.find((m) => m.userId === back.userId)!.role).toBe("builder");
    expect(stack.database.all("SELECT 1 FROM membership_organization_members WHERE subject_id = ?", back.userId)).toHaveLength(1);

    await leave(back);
    const third = await stack.invite(owner, org, "back@up.test");
    const byToken = await stack.api("POST", `/v1/organizations/${org}/invitations/accept`, back.token, { token: third.token });
    expect(byToken.status).toBe(200);
    expect((await directory(back)).status).toBe(200);
  });

  it("a non-member, a missing workspace and an API key are refused; other verbs on /members/me are not allowed", async () => {
    const stranger = await stack.signIn("stranger@up.test");
    expect((await leave(stranger)).status).toBe(404);
    expect((await leave(stranger, "org_00000000000040008000000000000000")).status).toBe(404);
    expect((await stack.api("DELETE", `/v1/organizations/${org}/members/me`)).status).toBe(401);
    expect((await stack.api("PATCH", `/v1/organizations/${org}/members/me`, owner.token, { role: "viewer" })).status).toBe(405);
    const asKey = await callMembership(stack.membershipEnv, "DELETE", `/v1/organizations/${org}/members/me`, {
      id: "sp_00000000000040008000000000000001",
      type: "service_principal",
    });
    expect(asKey.status).toBe(403);
  });

  it("the admin's remove route is unchanged", async () => {
    const person = await stack.addMember(owner, org, "out@up.test");
    const members = await json<{ data: { members: { id: string; subjectId: string }[] } }>(
      await stack.api("GET", `/v1/organizations/${org}/members`, owner.token),
    );
    const memberId = members.data.members.find((m) => m.subjectId === person.userId)!.id;
    expect((await stack.api("DELETE", `/v1/organizations/${org}/members/${memberId}`, owner.token)).status).toBe(200);
    expect((await directory(person)).status).toBe(404);
  });
});

// ── Limits ──────────────────────────────────────────────────

describe("limits that fit a messenger", () => {
  it("a new workspace is on the free plan with 100 members and 5 workspaces", async () => {
    const rows = stack.database.all<{ entitlement_key: string; enabled: number; limit_value: number | null }>(
      "SELECT entitlement_key, enabled, limit_value FROM billing_entitlements WHERE org_id = ? ORDER BY entitlement_key",
      uuidOf(org),
    );
    const byKey = Object.fromEntries(rows.map((r) => [r.entitlement_key, r]));
    expect(byKey["limit.members"]).toMatchObject({ enabled: 1, limit_value: 100 });
    expect(byKey["limit.organizations"]).toMatchObject({ enabled: 1, limit_value: 5 });
    expect(byKey["feature.multi_org"]).toMatchObject({ enabled: 1 });
  });

  it("the member gate still holds: the sixth invitation passes, and the limit is enforced where it is set", async () => {
    for (let i = 0; i < 6; i++) {
      expect((await stack.invite(owner, org, `m${i}@up.test`)).response.status).toBe(201);
    }
    // Owner + 6 pending = 7 seats. Set the workspace's limit to 7: full.
    stack.database.run(
      "UPDATE billing_entitlements SET limit_value = 7 WHERE org_id = ? AND entitlement_key = 'limit.members'",
      uuidOf(org),
    );
    const refused = await stack.invite(owner, org, "m7@up.test");
    expect(refused.response.status).toBe(412);
    expect((await json<ErrorBody>(refused.response)).error.details.reason).toBe("limit_reached");

    // Accepting uses the seat the invitation already held; it does not need a new one.
    const first = await stack.signIn("m0@up.test");
    const list = (await json<MineBody>(await mine(first))).data.invitations;
    expect((await accept(first, list[0]!.id)).status).toBe(200);
    // A decline frees a seat.
    const second = await stack.signIn("m1@up.test");
    const theirs = (await json<MineBody>(await mine(second))).data.invitations;
    expect((await decline(second, theirs[0]!.id)).status).toBe(200);
    expect((await stack.invite(owner, org, "m7@up.test")).response.status).toBe(201);
  });

  it("one account may own five workspaces and no more", async () => {
    for (let i = 2; i <= 5; i++) await stack.createWorkspace(owner, `Workspace ${i}`);
    const sixth = await stack.api("POST", "/v1/organizations", owner.token, { name: "Workspace 6" });
    expect(sixth.status).toBe(412);
    expect((await json<ErrorBody>(sixth)).error.details.reason).toBe("limit_reached");
  });

  it("being a member of other people's workspaces does not count, and does not make theirs the parent of mine", async () => {
    // Five owners each invite the same person.
    const guest = await stack.signIn("guest@up.test");
    await stack.invite(owner, org, "guest@up.test");
    for (let i = 0; i < 4; i++) {
      const o = await stack.signIn(`owner${i}@up.test`);
      const w = await stack.createWorkspace(o, `Their ${i}`);
      await stack.invite(o, w, "guest@up.test");
    }
    const invitations = (await json<MineBody>(await mine(guest))).data.invitations;
    expect(invitations).toHaveLength(5);
    for (const invitation of invitations) expect((await accept(guest, invitation.id)).status).toBe(200);

    const own = await stack.createWorkspace(guest, "My Own");
    const row = stack.database.all<{ parent_org_id: string | null }>(
      "SELECT parent_org_id FROM membership_organizations WHERE id = ?",
      uuidOf(own),
    );
    expect(row[0]!.parent_org_id).toBeNull();
    // Its own free plan, not a copy of somebody else's.
    expect(
      stack.database.all("SELECT 1 FROM billing_subscriptions WHERE org_id = ? AND status = 'active'", uuidOf(own)),
    ).toHaveLength(1);
  });
});

// ── Not from the internet ───────────────────────────────────

describe("membership-worker refuses a request that arrives on a public hostname", () => {
  it("answers 404 on workers.dev whatever headers are sent, and serves the same request over the binding", async () => {
    const path = `/v1/organizations/${org}/directory`;
    const actor = { id: owner.userId, type: "user", email: owner.email };
    for (const host of [
      "https://up-membership-worker-stage.cookpool.workers.dev",
      "https://up-membership-worker-prod.cookpool.workers.dev",
      "https://UP-MEMBERSHIP-WORKER-PROD.COOKPOOL.WORKERS.DEV",
    ]) {
      expect((await callMembership(stack.membershipEnv, "GET", path, actor, undefined, host)).status).toBe(404);
      expect((await callMembership(stack.membershipEnv, "GET", "/health", null, undefined, host)).status).toBe(404);
      expect((await callMembership(stack.membershipEnv, "GET", "/v1/invitations/mine", actor, undefined, host)).status).toBe(404);
    }
    expect((await callMembership(stack.membershipEnv, "GET", path, actor)).status).toBe(200);
    expect((await callMembership(stack.membershipEnv, "GET", "/health", null)).status).toBe(200);
  });
});
