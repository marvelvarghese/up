// up-safety SF-1: a member blocks another member, for themselves. From then
// on the server hands that person's direct messages to none of the blocker's
// Mailboxes, sends no push for them, and answers the sender exactly as it
// answers a delivered send. Groups are not filtered by the server. All it
// keeps is two member ids and a time.
import type { ListBlocksResponse, PutBlockResponse, SendMessageResponse } from "@saas/contracts/messaging";
import { BLOCK_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingAccountRepository } from "@saas/db/messaging";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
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

const blockPath = (userId: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/blocks/${userId}`;
const blocksPath = `/v1/organizations/${ORG_A_PUBLIC}/blocks`;
const messagesPath = (cnv: string) => `/v1/organizations/${ORG_A_PUBLIC}/conversations/${cnv}/messages`;
const subPath = (deviceId: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${deviceId}/push-subscription`;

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

describe("blocked people (SF-1)", () => {
  let h: Harness;
  let alice: RegisteredDevice;
  let aliceLaptop: RegisteredDevice;
  let bob: RegisteredDevice;
  let bobLaptop: RegisteredDevice;
  let carol: RegisteredDevice;
  let direct: string;
  let group: string;
  let pushes: string[];

  const rows = () =>
    h.database.db.prepare("SELECT * FROM messaging_blocks ORDER BY blocker_user_id, blocked_user_id").all() as Array<Record<string, unknown>>;

  /** A send from `sender`'s device to `to`, in `cnv`. */
  function sendFrom(sender: RegisteredDevice, who: string, cnv: string, to: RegisteredDevice[], extra: Record<string, unknown> = {}): Promise<Response> {
    return h.call("POST", messagesPath(cnv), who, {
      senderDeviceId: sender.id,
      envelopes: to.map((device) => ({ deviceId: device.id, type: 2, ciphertext: ciphertext("hello") })),
      ...extra,
    });
  }

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, CAROL);
    alice = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice phone" });
    aliceLaptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice laptop" });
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
    expect((await h.call("PUT", subPath(bob.id), BOB, subscription(1))).status).toBeLessThan(300);
    expect((await h.call("PUT", subPath(bobLaptop.id), BOB, subscription(2))).status).toBeLessThan(300);
  });

  afterEach(() => {
    h.close();
  });

  it("blocks and unblocks; the list is the member's own, newest first", async () => {
    const blocked = await h.call("PUT", blockPath(ALICE), BOB);
    expect(blocked.status).toBe(200);
    const body = (await json<Envelope<PutBlockResponse>>(blocked)).data.block;
    expect(body).toEqual({ userId: ALICE, blockedAt: expect.any(String) });
    // Blocking again keeps the first block and its time.
    expect((await json<Envelope<PutBlockResponse>>(await h.call("PUT", blockPath(ALICE), BOB))).data.block).toEqual(body);
    await h.call("PUT", blockPath(CAROL), BOB);

    const listed = await json<Envelope<ListBlocksResponse>>(await h.call("GET", blocksPath, BOB));
    expect(listed.data.blocks.map((b) => b.userId).sort()).toEqual([ALICE, CAROL].sort());
    // Nobody else's list, and nothing that says who blocked you.
    expect((await json<Envelope<ListBlocksResponse>>(await h.call("GET", blocksPath, ALICE))).data.blocks).toEqual([]);
    expect((await json<Envelope<ListBlocksResponse>>(await h.call("GET", blocksPath, CAROL))).data.blocks).toEqual([]);

    expect((await json<Envelope<{ removed: boolean }>>(await h.call("DELETE", blockPath(ALICE), BOB))).data.removed).toBe(true);
    expect((await json<Envelope<{ removed: boolean }>>(await h.call("DELETE", blockPath(ALICE), BOB))).data.removed).toBe(false);
    expect(rows().map((row) => [row.blocker_user_id, row.blocked_user_id])).toEqual([[BOB, CAROL]]);
  });

  it("refuses blocking yourself, someone who is not in the workspace, a malformed id, and another workspace", async () => {
    expect((await h.call("PUT", blockPath(BOB), BOB)).status).toBe(422);
    const stranger = `usr_${"5".repeat(32)}`;
    expect((await h.call("PUT", blockPath(stranger), BOB)).status).toBe(404);
    expect((await h.call("PUT", blockPath("not a user"), BOB)).status).toBe(404);
    expect((await h.call("PUT", blockPath(ALICE, ORG_B_PUBLIC), BOB)).status).toBeGreaterThanOrEqual(403);
    expect(rows()).toEqual([]);
  });

  it("caps how many people one member can block", async () => {
    const insert = h.database.db.prepare("INSERT INTO messaging_blocks (org_id, blocker_user_id, blocked_user_id, created_at) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < BLOCK_LIMITS.max; i++) insert.run(ORG_A, BOB, `usr_${String(i).padStart(32, "0")}`, new Date().toISOString());
    expect((await h.call("PUT", blockPath(ALICE), BOB)).status).toBe(422);
  });

  it("a blocked person's direct message reaches none of the blocker's devices, with no push, and the sender's answer is the usual one", async () => {
    // Before the block: delivered and pushed.
    const before = await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop]);
    expect(before.status).toBe(201);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
    expect(pushes).toHaveLength(2);
    const usual = (await json<Envelope<SendMessageResponse>>(before)).data;

    await h.call("PUT", blockPath(ALICE), BOB);
    pushes.length = 0;
    const after = await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop]);
    expect(after.status).toBe(201);
    // Nothing more for Bob; Alice's own laptop still gets her copy.
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
    expect(h.mailbox(bobLaptop).count("envelopes")).toBe(1);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(2);
    expect(pushes).toEqual([]);

    // The answer has the same shape as before: an id for every device, nothing dropped, nothing that says why.
    const answer = (await json<Envelope<SendMessageResponse>>(after)).data;
    expect(Object.keys(answer).sort()).toEqual(Object.keys(usual).sort());
    expect(answer.envelopes.map((e) => e.deviceId).sort()).toEqual(usual.envelopes.map((e) => e.deviceId).sort());
    for (const envelope of answer.envelopes) expect(envelope.id).toMatch(/^env_[0-9a-f]{32}$/);
    expect(answer.dropped).toEqual([]);
    expect(JSON.stringify(answer)).not.toMatch(/block/i);
  });

  it("the device list still has to be exact for a blocked sender: nothing tells them the list changed", async () => {
    await h.call("PUT", blockPath(ALICE), BOB);
    // Leaving the blocker's devices out is a mismatch, as it always was.
    const short = await sendFrom(alice, ALICE, direct, [aliceLaptop]);
    expect(short.status).toBe(409);
    expect(JSON.stringify(await short.json())).not.toMatch(/block/i);
  });

  it("an ephemeral frame (typing) from a blocked person goes nowhere either", async () => {
    await h.call("PUT", blockPath(ALICE), BOB);
    const typing = await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop], { ephemeral: true });
    expect(typing.status).toBe(201);
    expect(h.mailbox(bob).count("envelopes")).toBe(0);
  });

  it("the block is one way: the blocker can still be refused nothing, and unblocking restores delivery", async () => {
    await h.call("PUT", blockPath(ALICE), BOB);
    // Bob to Alice: the server delivers (his own app stops him from writing; the server does not need to).
    expect((await sendFrom(bob, BOB, direct, [bobLaptop, alice, aliceLaptop])).status).toBe(201);
    expect(h.mailbox(alice).count("envelopes")).toBe(1);

    await h.call("DELETE", blockPath(ALICE), BOB);
    expect((await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop])).status).toBe(201);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("groups are not filtered by the server: a blocked member's group message is delivered (the blocker's device collapses it)", async () => {
    await h.call("PUT", blockPath(ALICE), BOB);
    expect((await sendFrom(alice, ALICE, group, [aliceLaptop, bob, bobLaptop, carol])).status).toBe(201);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
    expect(h.mailbox(carol).count("envelopes")).toBe(1);
  });

  it("someone else's block changes nothing between two other people", async () => {
    await h.call("PUT", blockPath(ALICE), CAROL);
    expect((await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop])).status).toBe(201);
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("if the blocks cannot be read, nothing is delivered and the sender is asked to try again", async () => {
    h.database.db.exec("ALTER TABLE messaging_blocks RENAME TO messaging_blocks_gone");
    const response = await sendFrom(alice, ALICE, direct, [aliceLaptop, bob, bobLaptop]);
    expect(response.status).toBe(503);
    expect(h.mailbox(bob).count("envelopes")).toBe(0);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(0);
  });

  it("deleting an account deletes the blocks it made and the blocks made of it", async () => {
    await h.call("PUT", blockPath(ALICE), BOB);
    await h.call("PUT", blockPath(BOB), CAROL);
    await h.call("PUT", blockPath(ALICE), CAROL);
    const executor = createSqlExecutor(h.env.PLATFORM_DB!);
    try {
      await createMessagingAccountRepository(executor).purge(BOB);
    } finally {
      await executor.dispose();
    }
    expect(rows().map((row) => [row.blocker_user_id, row.blocked_user_id])).toEqual([[CAROL, ALICE]]);
  });
});
