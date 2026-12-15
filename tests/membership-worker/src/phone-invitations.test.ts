/**
 * Invitations by mobile number (up-phone PH-4), end to end through the real
 * edge, identity and membership routers on one SQLite database
 * (./people-harness.ts): an invitation to a number reaches the person who
 * verified that number, by id and by link, and to nobody else; it is never
 * emailed; and a phone-only account's placeholder email can't sign in.
 */
import { createStack, json, type Stack, type Person } from "./people-harness";

let stack: Stack;
let owner: Person;
let org: string;

beforeEach(async () => {
  stack = createStack();
  owner = await stack.signIn("olive@up.test", "Olive Owner");
  org = await stack.createWorkspace(owner, "Hill Walkers");
});

afterEach(() => stack.close());

/** Sign in by number on the edge; stage-style delivery hands the code back. */
async function signInByPhone(phone: string, displayName: string): Promise<Person> {
  const started = await stack.api("POST", "/v1/auth/phone/start", null, { phone });
  if (started.status !== 200) throw new Error(`phone/start ${started.status} ${await started.text()}`);
  const start = await json<{ data: { challengeId: string; delivery: { code: string } } }>(started);
  const verified = await stack.api("POST", "/v1/auth/phone/verify", null, {
    challengeId: start.data.challengeId,
    code: start.data.delivery.code,
    displayName,
  });
  if (verified.status !== 200) throw new Error(`phone/verify ${verified.status} ${await verified.text()}`);
  const done = await json<{ data: { token: string; user: { id: string; email: string } } }>(verified);
  return { token: done.data.token, userId: done.data.user.id, email: done.data.user.email };
}

async function inviteNumber(phone: string) {
  const before = stack.notifications.length;
  const response = await stack.api("POST", `/v1/organizations/${org}/invitations`, owner.token, { phone, role: "viewer" });
  const body = await json<{ data: { invitation: { id: string; email: string }; delivery?: { mode: string; token: string } } }>(response);
  return { status: response.status, body, emailed: stack.notifications.slice(before) };
}

const PHONE = "+447700900123";

describe("invitations by mobile number (PH-4)", () => {
  it("files the invitation under the number, hands the link to the inviter, and emails nobody", async () => {
    const sent = await inviteNumber("+44 7700 900123");
    expect(sent.status).toBe(201);
    expect(sent.body.data.invitation.email).toBe(`${PHONE}@phone.up.invalid`);
    expect(sent.body.data.delivery?.mode).toBe("share");
    expect(sent.body.data.delivery?.token).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.emailed).toEqual([]);
  });

  it("refuses what isn't a number, both at once, and a placeholder as an email", async () => {
    for (const body of [{ phone: "07700900123" }, { phone: PHONE, email: "a@x.com" }, { email: "usr_1@phone.up.invalid" }]) {
      const response = await stack.api("POST", `/v1/organizations/${org}/invitations`, owner.token, { ...body, role: "viewer" });
      expect(response.status).toBe(422);
    }
  });

  it("shows the invitation to whoever signs in with that number, who accepts it by id", async () => {
    const sent = await inviteNumber(PHONE);
    const asha = await signInByPhone(PHONE, "Asha");
    const mine = await json<{ data: { invitations: { id: string; organization: { name: string } }[] } }>(
      await stack.api("GET", "/v1/invitations/mine", asha.token),
    );
    expect(mine.data.invitations.map((i) => [i.id, i.organization.name])).toEqual([[sent.body.data.invitation.id, "Hill Walkers"]]);
    const accepted = await stack.api("POST", `/v1/invitations/${sent.body.data.invitation.id}/accept`, asha.token);
    expect(accepted.status).toBe(200);
    // A phone-only account is never emailed, about joining or anything else.
    expect(stack.notifications.filter((n) => n.recipient.address.endsWith(".invalid"))).toEqual([]);
  });

  it("the link works for the number's holder, and for nobody else", async () => {
    const sent = await inviteNumber(PHONE);
    const stranger = await signInByPhone("+447700900999", "Stranger");
    const refused = await stack.api("POST", `/v1/organizations/${org}/invitations/accept`, stranger.token, {
      token: sent.body.data.delivery!.token,
    });
    expect(refused.status).toBe(404);
    const asha = await signInByPhone(PHONE, "Asha");
    const accepted = await stack.api("POST", `/v1/organizations/${org}/invitations/accept`, asha.token, {
      token: sent.body.data.delivery!.token,
    });
    expect(accepted.status).toBe(200);
  });

  it("an email account that adds the number sees the invitation too, and can decline it", async () => {
    const sent = await inviteNumber(PHONE);
    const ben = await stack.signIn("ben@up.test", "Ben");
    expect((await json<{ data: { invitations: unknown[] } }>(await stack.api("GET", "/v1/invitations/mine", ben.token))).data.invitations).toEqual([]);

    const start = await json<{ data: { challengeId: string; delivery: { code: string } } }>(
      await stack.api("POST", "/v1/auth/phone/add/start", ben.token, { phone: PHONE }),
    );
    const added = await stack.api("POST", "/v1/auth/phone/add/verify", ben.token, {
      challengeId: start.data.challengeId,
      code: start.data.delivery.code,
    });
    expect(added.status).toBe(200);

    const profile = await json<{ data: { user: { phones?: string[] } } }>(await stack.api("GET", "/v1/auth/profile", ben.token));
    expect(profile.data.user.phones).toEqual([PHONE]);

    const mine = await json<{ data: { invitations: { id: string }[] } }>(await stack.api("GET", "/v1/invitations/mine", ben.token));
    expect(mine.data.invitations.map((i) => i.id)).toEqual([sent.body.data.invitation.id]);
    const declined = await stack.api("POST", `/v1/invitations/${sent.body.data.invitation.id}/decline`, ben.token);
    expect(declined.status).toBe(200);
  });

  it("a phone-only account's placeholder email can't be used to sign in by email", async () => {
    const asha = await signInByPhone(PHONE, "Asha");
    expect(asha.email.endsWith("@phone.up.invalid")).toBe(true);
    const started = await stack.api("POST", "/v1/auth/login/start", null, { email: asha.email });
    expect(started.status).toBe(422);
  });

  it("the profile lists a person's numbers, and an email account has none", async () => {
    const asha = await signInByPhone(PHONE, "Asha");
    const a = await json<{ data: { user: { phones?: string[] } } }>(await stack.api("GET", "/v1/auth/profile", asha.token));
    expect(a.data.user.phones).toEqual([PHONE]);
    const o = await json<{ data: { user: { phones?: string[] } } }>(await stack.api("GET", "/v1/auth/profile", owner.token));
    expect(o.data.user.phones).toEqual([]);
  });
});
