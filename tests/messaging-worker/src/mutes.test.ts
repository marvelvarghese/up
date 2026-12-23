// up-flow FL-2: a member mutes a conversation for themselves; the server then
// leaves out the content-free push for that member's devices, unless the
// sender marked the envelope as a mention. All it keeps is the conversation's
// id and an end time.
import type {
  ListConversationMutesResponse,
  PutConversationMuteResponse,
} from "@saas/contracts/messaging";
import { MUTE_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationMuteRepository, createMessagingAccountRepository } from "@saas/db/messaging";
import { applyRetention } from "@saas/db/retention";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ciphertext,
  createGroup,
  createHarness,
  json,
  openDirect,
  registerDevice,
  type Harness,
  type RegisteredDevice,
} from "./helpers";

interface Envelope<T> {
  data: T;
}

const mutePath = (cnv: string) => `/v1/organizations/${ORG_A_PUBLIC}/conversations/${cnv}/mute`;
const mutesPath = `/v1/organizations/${ORG_A_PUBLIC}/conversation-mutes`;
const messagesPath = (cnv: string) => `/v1/organizations/${ORG_A_PUBLIC}/conversations/${cnv}/messages`;
const subPath = (deviceId: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${deviceId}/push-subscription`;
const DAY = 86_400_000;

const subscription = (n: number) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/example-token-${n}`,
  keys: {
    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
});

async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKey: Buffer.from(raw).toString("base64url"), privateKey: jwk.d! };
}

describe("muted conversations (FL-2)", () => {
  let h: Harness;
  let alice: RegisteredDevice;
  let bob: RegisteredDevice;
  let bobLaptop: RegisteredDevice;
  let carol: RegisteredDevice;
  let direct: string;
  let group: string;
  let pushes: string[];

  const rows = () =>
    h.database.db.prepare("SELECT * FROM messaging_conversation_mutes ORDER BY user_id, conversation_id").all() as Array<Record<string, unknown>>;

  /** Alice sends to everyone in `cnv`; `mention` marks those devices' envelopes. */
  async function sendFromAlice(cnv: string, to: RegisteredDevice[], mention: RegisteredDevice[] = []): Promise<Response> {
    return h.call("POST", messagesPath(cnv), ALICE, {
      senderDeviceId: alice.id,
      envelopes: to.map((device) => ({
        deviceId: device.id,
        type: 2,
        ciphertext: ciphertext("hello"),
        ...(mention.includes(device) ? { mention: true } : {}),
      })),
    });
  }

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, CAROL);
    alice = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice phone" });
    bob = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob phone" });
    bobLaptop = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob laptop" });
    carol = await registerDevice(h, CAROL, ORG_A_PUBLIC, { identity: 3, name: "Carol phone" });
    direct = await openDirect(h, ALICE, BOB);
    group = await createGroup(h, ALICE, [BOB, CAROL]);

    const vapid = await vapidKeys();
    h.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    h.env.VAPID_PRIVATE_KEY = vapid.privateKey;
    pushes = [];
    h.env.PUSH_FETCH = (async (input: RequestInfo | URL) => {
      pushes.push(String(input));
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    // Every recipient device is offline and has a push subscription.
    expect((await h.call("PUT", subPath(bob.id), BOB, subscription(1))).status).toBeLessThan(300);
    expect((await h.call("PUT", subPath(bobLaptop.id), BOB, subscription(2))).status).toBeLessThan(300);
    expect((await h.call("PUT", subPath(carol.id), CAROL, subscription(3))).status).toBeLessThan(300);
  });

  afterEach(() => {
    h.close();
  });

  it("mutes until a time, for good, and unmutes; the list is the member's own", async () => {
    const until = new Date(Date.now() + 8 * 3600_000).toISOString();
    const timed = await h.call("PUT", mutePath(direct), BOB, { until });
    expect(timed.status).toBe(200);
    expect((await json<Envelope<PutConversationMuteResponse>>(timed)).data.mute).toEqual({ conversationId: direct, until });

    const always = await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    expect((await json<Envelope<PutConversationMuteResponse>>(always)).data.mute).toEqual({ conversationId: group, until: "forever" });

    const listed = await json<Envelope<ListConversationMutesResponse>>(await h.call("GET", mutesPath, BOB));
    expect(listed.data.mutes).toEqual(
      [
        { conversationId: direct, until },
        { conversationId: group, until: "forever" },
      ].sort((a, b) => (a.conversationId < b.conversationId ? -1 : 1)),
    );
    // Alice and Carol muted nothing, and see nothing of Bob's.
    expect((await json<Envelope<ListConversationMutesResponse>>(await h.call("GET", mutesPath, ALICE))).data.mutes).toEqual([]);
    expect((await json<Envelope<ListConversationMutesResponse>>(await h.call("GET", mutesPath, CAROL))).data.mutes).toEqual([]);

    // Changing the end replaces the row; unmuting deletes it.
    await h.call("PUT", mutePath(direct), BOB, { until: "forever" });
    expect(rows()).toHaveLength(2);
    const off = await h.call("PUT", mutePath(direct), BOB, { until: null });
    expect((await json<Envelope<PutConversationMuteResponse>>(off)).data.mute).toBeNull();
    expect(rows()).toHaveLength(1);
    // Unmuting what is not muted is not an error.
    expect((await h.call("PUT", mutePath(direct), BOB, { until: null })).status).toBe(200);
  });

  it("keeps the conversation, the member, the workspace and an end time, and nothing else", async () => {
    await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    const [row] = rows();
    expect(Object.keys(row!).sort()).toEqual(["conversation_id", "muted_until", "org_id", "updated_at", "user_id"]);
    expect(row).toMatchObject({ user_id: BOB, org_id: ORG_A, muted_until: null });
  });

  it("refuses a time in the past, too far ahead, or not a time; and anyone who is not in the conversation", async () => {
    for (const until of [new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + (MUTE_LIMITS.maxDays + 2) * DAY).toISOString(), "tomorrow", 5, undefined]) {
      const res = await h.call("PUT", mutePath(direct), BOB, { until });
      expect(res.status).toBe(422);
    }
    // Carol is in the workspace, not in Alice and Bob's chat: the same 404 as a chat that does not exist.
    expect((await h.call("PUT", mutePath(direct), CAROL, { until: "forever" })).status).toBe(404);
    expect((await h.call("PUT", mutePath(`cnv_${"0".repeat(32)}`), BOB, { until: "forever" })).status).toBe(404);
    expect((await h.call("GET", mutePath(direct), BOB)).status).toBe(405);
    expect(rows()).toEqual([]);
  });

  it("a muted conversation sends no push to any of the member's devices; everyone else's still go", async () => {
    // Nothing muted: a group message wakes Bob's two devices and Carol's one.
    expect((await sendFromAlice(group, [bob, bobLaptop, carol])).status).toBe(201);
    expect(pushes.sort()).toEqual([subscription(1).endpoint, subscription(2).endpoint, subscription(3).endpoint]);

    pushes.length = 0;
    await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    expect((await sendFromAlice(group, [bob, bobLaptop, carol])).status).toBe(201);
    expect(pushes).toEqual([subscription(3).endpoint]);
    // The envelopes are all stored: a mute silences the push, never the message.
    expect(h.mailbox(bob).count("envelopes")).toBe(2);
    expect(h.mailbox(bobLaptop).count("envelopes")).toBe(2);

    // The mute is of that conversation only.
    pushes.length = 0;
    expect((await sendFromAlice(direct, [bob, bobLaptop])).status).toBe(201);
    expect(pushes.sort()).toEqual([subscription(1).endpoint, subscription(2).endpoint]);

    // Unmuted: the pushes are back.
    pushes.length = 0;
    await h.call("PUT", mutePath(group), BOB, { until: null });
    expect((await sendFromAlice(group, [bob, bobLaptop, carol])).status).toBe(201);
    expect(pushes).toHaveLength(3);
  });

  it("a mention goes through the mute, to the mentioned member only", async () => {
    await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    await h.call("PUT", mutePath(group), CAROL, { until: "forever" });
    // Alice mentions Bob: his devices are woken, Carol's is not.
    expect((await sendFromAlice(group, [bob, bobLaptop, carol], [bob, bobLaptop])).status).toBe(201);
    expect(pushes.sort()).toEqual([subscription(1).endpoint, subscription(2).endpoint]);
    // `mention` must be a boolean.
    const bad = await h.call("POST", messagesPath(group), ALICE, {
      senderDeviceId: alice.id,
      envelopes: [bob, bobLaptop, carol].map((device) => ({ deviceId: device.id, type: 2, ciphertext: ciphertext("x"), mention: "yes" })),
    });
    expect(bad.status).toBe(422);
  });

  it("a mute ends on its own: past its time it silences nothing, is not listed, and the sweep deletes it", async () => {
    await h.call("PUT", mutePath(direct), BOB, { until: new Date(Date.now() + 3600_000).toISOString() });
    expect((await sendFromAlice(direct, [bob, bobLaptop])).status).toBe(201);
    expect(pushes).toEqual([]);

    // An hour and a bit later (the row's time is moved back rather than the clock forward).
    h.database.db.prepare("UPDATE messaging_conversation_mutes SET muted_until = ?").run(new Date(Date.now() - 1000).toISOString());
    expect((await sendFromAlice(direct, [bob, bobLaptop])).status).toBe(201);
    expect(pushes).toHaveLength(2);
    expect((await json<Envelope<ListConversationMutesResponse>>(await h.call("GET", mutesPath, BOB))).data.mutes).toEqual([]);

    await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      const deleted = await applyRetention(executor, new Date());
      expect(deleted.messaging_conversation_mutes).toBe(1);
    } finally {
      await executor.dispose();
    }
    // "Forever" is not swept.
    expect(rows().map((row) => row.muted_until)).toEqual([null]);
  });

  it("deleting the account deletes the member's mutes", async () => {
    await h.call("PUT", mutePath(direct), BOB, { until: "forever" });
    await h.call("PUT", mutePath(group), BOB, { until: "forever" });
    await h.call("PUT", mutePath(group), CAROL, { until: "forever" });
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      await createMessagingAccountRepository(executor).purge(BOB);
    } finally {
      await executor.dispose();
    }
    expect(rows().map((row) => row.user_id)).toEqual([CAROL]);
  });
  it("a group with more members than D1 takes bound parameters (100): the muted ones are still found", async () => {
    // Bob mutes through the API; 149 more members of a large group muted it too, half of them only until an hour ago.
    expect((await h.call("PUT", mutePath(group), BOB, { until: "forever" })).status).toBe(200);
    const bobs = rows()[0]!;
    const now = new Date();
    const past = new Date(now.getTime() - 3600_000).toISOString();
    const members = Array.from({ length: 149 }, (_, n) => `usr_${String(n).padStart(32, "0")}`);
    const insert = h.database.db.prepare(
      "INSERT INTO messaging_conversation_mutes (conversation_id, user_id, org_id, muted_until, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    members.forEach((userId, n) => insert.run(String(bobs.conversation_id), userId, String(bobs.org_id), n % 2 === 0 ? null : past, now.toISOString()));

    // D1's limit, which the test database does not have of its own.
    let most = 0;
    const real = createSqlExecutor(h.database.binding);
    const limited = {
      ...real,
      execute: ((sql: string, params: unknown[] = []) => {
        most = Math.max(most, params.length);
        if (params.length > 100) throw new Error("too many SQL variables");
        return real.execute(sql, params as never);
      }) as typeof real.execute,
    };
    // Asked about 150 members: Bob, 148 of the others, and one who muted nothing.
    const asked = [BOB, ...members.slice(0, 148), CAROL];
    const result = await createConversationMuteRepository(limited).mutedMembers(String(bobs.org_id), String(bobs.conversation_id), asked, now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(most).toBeLessThanOrEqual(100);
    const expected = [BOB, ...members.slice(0, 148).filter((_, n) => n % 2 === 0)].sort();
    expect([...result.value].sort()).toEqual(expected);
    // Not asked about, so not answered: the 149th member, muted though they are.
    expect(result.value.has(members[148]!)).toBe(false);
  });
});
