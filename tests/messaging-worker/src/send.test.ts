import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type {
  DeviceListMismatchDetails,
  ReceivedEnvelope,
  SendMessageResponse,
} from "@saas/contracts/messaging";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B,
  ORG_B_PUBLIC,
  ciphertext,
  connect,
  createGroup,
  createHarness,
  failingFetcher,
  json,
  openDirect,
  registerDevice,
  send,
  type Harness,
  type RegisteredDevice,
} from "./helpers";

interface Envelope<T> {
  data: T;
}
interface ErrorBody<D = Record<string, unknown>> {
  error: { code: string; message: string; details: D };
}

const DAVE = `usr_${"da7e".padStart(32, "0")}`;

const messagesPath = (cnv: string, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/conversations/${cnv}/messages`;

/** Every envelope row in every Mailbox that exists. */
function storedEverywhere(h: Harness): number {
  let total = 0;
  for (const object of h.mailboxes.all().values()) total += object.count("envelopes");
  return total;
}

describe("POST /conversations/{cnv}/messages", () => {
  let h: Harness;
  let alicePhone: RegisteredDevice;
  let aliceLaptop: RegisteredDevice;
  let bobPhone: RegisteredDevice;
  let direct: string;

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, DAVE);
    alicePhone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice phone" });
    aliceLaptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice laptop" });
    bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob phone" });
    direct = await openDirect(h, ALICE, BOB);
  });

  afterEach(() => {
    h.close();
  });

  // ── The happy path ────────────────────────────────────────

  it("stores one envelope in each recipient device's mailbox, the sender's other devices included", async () => {
    const before = Date.now();
    const res = await send(h, ALICE, direct, alicePhone, [
      { to: bobPhone, text: "for bob", type: 3 },
      { to: aliceLaptop, text: "for my laptop", type: 2 },
    ]);
    expect(res.status).toBe(201);
    const { data } = await json<Envelope<SendMessageResponse>>(res);

    expect(Date.parse(data.sentAt)).toBeGreaterThanOrEqual(before);
    expect(data.dropped).toEqual([]);
    expect(data.envelopes.map((e) => e.deviceId).sort()).toEqual([bobPhone.id, aliceLaptop.id].sort());
    for (const envelope of data.envelopes) expect(envelope.id).toMatch(/^env_[0-9a-f]{32}$/);

    // Bob's mailbox holds exactly his copy.
    const bobs = h.mailbox(bobPhone).dump().envelopes!;
    expect(bobs).toHaveLength(1);
    expect(bobs[0]).toMatchObject({
      id: data.envelopes.find((e) => e.deviceId === bobPhone.id)!.id.slice(4),
      conversation_id: direct,
      sender_user_id: ALICE,
      sender_device_id: alicePhone.id,
      sender_device_number: 1,
      type: 3,
      received_at: Date.parse(data.sentAt),
    });
    expect(Buffer.from(bobs[0]!.ciphertext as Uint8Array).toString("utf8")).toBe("for bob");

    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(1);
    // The sending device gets nothing.
    expect(h.mailbox(alicePhone).count("envelopes")).toBe(0);
    // And the database gets nothing at all: there is no envelope table in it.
    const tables = h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name).filter((n) => /envelope|message(?!_)/.test(n) && n.startsWith("messaging_"))).toEqual([]);
  });

  // ── UP-11: repeats and latency ─────────────────────────────

  it("a send repeated under the same Idempotency-Key reaches each device once and answers the same ids", async () => {
    const envelopes = [
      { to: bobPhone, text: "once", type: 3 },
      { to: aliceLaptop, text: "once too", type: 2 },
    ];
    const first = await send(h, ALICE, direct, alicePhone, envelopes, { idempotencyKey: "key-repeat-1" });
    expect(first.status).toBe(201);
    const again = await send(h, ALICE, direct, alicePhone, envelopes, { idempotencyKey: "key-repeat-1" });
    expect(again.status).toBe(201);
    const ids = async (res: Response) =>
      (await json<Envelope<SendMessageResponse>>(res)).data.envelopes.map((e) => `${e.deviceId}=${e.id}`).sort();
    expect(await ids(again)).toEqual(await ids(first));
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(1);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(1);

    // A new key is a new send; no key at all is never deduplicated.
    expect((await send(h, ALICE, direct, alicePhone, envelopes, { idempotencyKey: "key-repeat-2" })).status).toBe(201);
    expect((await send(h, ALICE, direct, alicePhone, envelopes)).status).toBe(201);
    expect((await send(h, ALICE, direct, alicePhone, envelopes)).status).toBe(201);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(4);
  });

  it("scopes a send's key to the sending device: another device's send under the same key is delivered", async () => {
    await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "from phone" }, { to: aliceLaptop, text: "x" }], {
      idempotencyKey: "shared-key",
    });
    const res = await send(h, ALICE, direct, aliceLaptop, [{ to: bobPhone, text: "from laptop" }, { to: alicePhone, text: "y" }], {
      idempotencyKey: "shared-key",
    });
    expect(res.status).toBe(201);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(2);
  });

  it("a key whose send was refused with 409 still delivers when the corrected send reuses it", async () => {
    const short = await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "no laptop" }], { idempotencyKey: "k-409" });
    expect(short.status).toBe(409);
    const full = await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "ok" }, { to: aliceLaptop, text: "ok" }], {
      idempotencyKey: "k-409",
    });
    expect(full.status).toBe(201);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(1);
  });

  it("reports its phases in Server-Timing, and answers an outsider 404 even though the reads ran beside the check", async () => {
    const res = await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "t" }, { to: aliceLaptop, text: "t" }]);
    const timing = res.headers.get("server-timing") ?? "";
    for (const phase of ["msg_authz", "msg_load", "msg_members", "msg_deliver"]) expect(timing).toContain(phase);

    const outsider = await send(h, CAROL, direct, alicePhone, [{ to: bobPhone, text: "no" }]);
    expect(outsider.status).toBe(404);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(1);
  });

  it("an empty ephemeral send stores nothing and answers the device list (how a client learns it before its first message)", async () => {
    const res = await send(h, ALICE, direct, alicePhone, [], { ephemeral: true, idempotencyKey: "prime-1" });
    expect(res.status).toBe(409);
    const body = await json<ErrorBody<DeviceListMismatchDetails>>(res);
    expect(body.error.details.devices.map((d) => d.deviceId).sort()).toEqual([aliceLaptop.id, bobPhone.id].sort());
    expect(storedEverywhere(h)).toBe(0);
  });

  it("writes no audit event for a send", async () => {
    const events = h.database.count("events_event_log");
    const audit = h.database.count("events_audit_entries");
    await send(h, ALICE, direct, alicePhone, [
      { to: bobPhone, text: "x" },
      { to: aliceLaptop, text: "x" },
    ]);
    expect(h.database.count("events_event_log")).toBe(events);
    expect(h.database.count("events_audit_entries")).toBe(audit);
  });

  it("gives each copy of one message the same timestamp, and stamps the sender's device number", async () => {
    // Alice's laptop is her second device: number 2.
    const res = await send(h, ALICE, direct, aliceLaptop, [
      { to: bobPhone, text: "a" },
      { to: alicePhone, text: "a" },
    ]);
    const { data } = await json<Envelope<SendMessageResponse>>(res);
    const rows = [h.mailbox(bobPhone), h.mailbox(alicePhone)].map((m) => m.dump().envelopes![0]!);
    expect(rows.map((r) => r.received_at)).toEqual([Date.parse(data.sentAt), Date.parse(data.sentAt)]);
    expect(rows.map((r) => r.sender_device_number)).toEqual([2, 2]);
  });

  it("accepts an empty send when the sending device is the only device there is", async () => {
    // Dave has no device; Alice has only one in this conversation's world.
    await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${aliceLaptop.id}`, ALICE);
    const lonely = await openDirect(h, ALICE, DAVE);
    const res = await send(h, ALICE, lonely, alicePhone, []);
    expect(res.status).toBe(201);
    expect((await json<Envelope<SendMessageResponse>>(res)).data.envelopes).toEqual([]);
  });

  // ── Who may send ──────────────────────────────────────────

  it("answers 404 to a member of the workspace who is not in the conversation", async () => {
    const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 4 });
    const res = await send(h, DAVE, direct, davePhone, [{ to: bobPhone, text: "let me in" }]);
    expect(res.status).toBe(404);
    expect(storedEverywhere(h)).toBe(0);
  });

  it("answers 404 for a conversation that does not exist, or is in another workspace", async () => {
    h.directory.add(ORG_B, ALICE);
    const missing = await send(h, ALICE, `cnv_${"0".repeat(32)}`, alicePhone, []);
    const elsewhere = await send(h, ALICE, direct, alicePhone, [], { org: ORG_B_PUBLIC });
    expect([missing.status, elsewhere.status]).toEqual([404, 404]);
  });

  it("answers 404 to someone who is not a member of the workspace, and 401 without a session", async () => {
    expect((await send(h, CAROL, direct, alicePhone, [])).status).toBe(404);
    const anonymous = await h.call("POST", messagesPath(direct), null, { senderDeviceId: alicePhone.id, envelopes: [] });
    expect(anonymous.status).toBe(401);
  });

  it("answers 404 to a member who has left the group", async () => {
    const group = await createGroup(h, ALICE, [BOB]);
    await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${group}/members`, BOB, { remove: [BOB] });
    const res = await send(h, BOB, group, bobPhone, [
      { to: alicePhone, text: "still here?" },
      { to: aliceLaptop, text: "still here?" },
    ]);
    expect(res.status).toBe(404);
    expect(storedEverywhere(h)).toBe(0);
  });

  it.each([
    ["someone else's device", () => bobPhone],
    ["a device that does not exist", () => ({ id: `dev_${"0".repeat(32)}`, uuid: "" })],
  ])("refuses a sender device that is %s", async (_label, pick) => {
    const res = await send(h, ALICE, direct, pick() as RegisteredDevice, [
      { to: bobPhone, text: "x" },
      { to: aliceLaptop, text: "x" },
    ]);
    expect(res.status).toBe(403);
    expect((await json<ErrorBody>(res)).error.code).toBe("sender_device_invalid");
    expect(storedEverywhere(h)).toBe(0);
  });

  it("refuses a sender device that was revoked", async () => {
    await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${aliceLaptop.id}`, ALICE);
    const res = await send(h, ALICE, direct, aliceLaptop, [{ to: bobPhone, text: "x" }, { to: alicePhone, text: "x" }]);
    expect(res.status).toBe(403);
    expect(storedEverywhere(h)).toBe(0);
  });

  // ── The device-list rule ──────────────────────────────────

  describe("all or nothing against the device list", () => {
    async function mismatch(res: Response): Promise<DeviceListMismatchDetails> {
      expect(res.status).toBe(409);
      const body = await json<ErrorBody<DeviceListMismatchDetails>>(res);
      expect(body.error.code).toBe("device_list_mismatch");
      return body.error.details;
    }

    const full = (): DeviceListMismatchDetails["devices"] =>
      [
        { userId: ALICE, deviceId: aliceLaptop.id, deviceNumber: 2 },
        { userId: BOB, deviceId: bobPhone.id, deviceNumber: 1 },
      ].sort((a, b) => a.deviceId.localeCompare(b.deviceId));

    const sorted = (devices: DeviceListMismatchDetails["devices"]) =>
      [...devices].sort((a, b) => a.deviceId.localeCompare(b.deviceId));

    it("a missing device: 409 with the current list, and nothing stored anywhere", async () => {
      const details = await mismatch(await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "only bob" }]));
      expect(sorted(details.devices)).toEqual(full());
      expect(details.missing).toEqual([aliceLaptop.id]);
      expect(details.extra).toEqual([]);
      expect(storedEverywhere(h)).toBe(0);
      // Not even Bob's copy, which on its own was fine.
      expect(h.mailboxes.calls.filter((c) => c.path === "/deliver")).toEqual([]);
    });

    it("an extra device: 409, and nothing stored anywhere", async () => {
      const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 4 });
      const details = await mismatch(
        await send(h, ALICE, direct, alicePhone, [
          { to: bobPhone, text: "x" },
          { to: aliceLaptop, text: "x" },
          { to: davePhone, text: "and dave, who is not in this conversation" },
        ]),
      );
      expect(details.extra).toEqual([davePhone.id]);
      expect(details.missing).toEqual([]);
      expect(storedEverywhere(h)).toBe(0);
      expect(h.mailboxes.calls.filter((c) => c.path === "/deliver")).toEqual([]);
    });

    it("the sending device named as a recipient is an extra", async () => {
      const details = await mismatch(
        await send(h, ALICE, direct, alicePhone, [
          { to: bobPhone, text: "x" },
          { to: aliceLaptop, text: "x" },
          { to: alicePhone, text: "to myself" },
        ]),
      );
      expect(details.extra).toEqual([alicePhone.id]);
      expect(storedEverywhere(h)).toBe(0);
    });

    it("a revoked device: the old list is refused, the new list goes through", async () => {
      const bobTablet = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob tablet" });
      await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${bobTablet.id}`, BOB);

      const stale = [
        { to: bobPhone, text: "x" },
        { to: bobTablet, text: "x" },
        { to: aliceLaptop, text: "x" },
      ];
      const details = await mismatch(await send(h, ALICE, direct, alicePhone, stale));
      expect(details.extra).toEqual([bobTablet.id]);
      expect(sorted(details.devices)).toEqual(full());
      expect(storedEverywhere(h)).toBe(0);

      const retry = await send(h, ALICE, direct, alicePhone, stale.filter((e) => e.to !== bobTablet));
      expect(retry.status).toBe(201);
      expect(storedEverywhere(h)).toBe(2);
    });

    it("a newly registered device: the old list is refused until it is included", async () => {
      const bobTablet = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob tablet" });
      const details = await mismatch(
        await send(h, ALICE, direct, alicePhone, [
          { to: bobPhone, text: "x" },
          { to: aliceLaptop, text: "x" },
        ]),
      );
      expect(details.missing).toEqual([bobTablet.id]);
      expect(details.devices).toContainEqual({ userId: BOB, deviceId: bobTablet.id, deviceNumber: 2 });
      expect(storedEverywhere(h)).toBe(0);
    });

    it("a member removed from the group: their devices no longer count and get nothing", async () => {
      const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 4 });
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const everyone = [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
        { to: davePhone, text: "x" },
      ];
      expect((await send(h, ALICE, group, alicePhone, everyone)).status).toBe(201);
      expect(h.mailbox(davePhone).count("envelopes")).toBe(1);

      await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${group}/members`, ALICE, { remove: [DAVE] });

      const details = await mismatch(await send(h, ALICE, group, alicePhone, everyone));
      expect(details.extra).toEqual([davePhone.id]);
      expect(details.devices.map((d) => d.userId)).not.toContain(DAVE);
      // Dave still has the one message from before, and nothing new.
      expect(h.mailbox(davePhone).count("envelopes")).toBe(1);

      expect((await send(h, ALICE, group, alicePhone, everyone.slice(0, 2))).status).toBe(201);
      expect(h.mailbox(davePhone).count("envelopes")).toBe(1);
    });

    it("a conversation member removed from the WORKSPACE: does not count, must not receive", async () => {
      // Bob is still listed in the conversation. Membership says he is gone.
      h.directory.remove(ORG_A, BOB);

      const details = await mismatch(
        await send(h, ALICE, direct, alicePhone, [
          { to: bobPhone, text: "are you still there" },
          { to: aliceLaptop, text: "x" },
        ]),
      );
      expect(details.extra).toEqual([bobPhone.id]);
      expect(details.devices).toEqual([{ userId: ALICE, deviceId: aliceLaptop.id, deviceNumber: 2 }]);
      expect(storedEverywhere(h)).toBe(0);

      // The list the server now asks for leaves Bob out, and Bob gets nothing.
      expect((await send(h, ALICE, direct, alicePhone, [{ to: aliceLaptop, text: "x" }])).status).toBe(201);
      expect(h.mailbox(bobPhone).count("envelopes")).toBe(0);
    });

    it("does not guess when membership cannot be asked: 503, nothing stored", async () => {
      // Let the caller's own check through, then fail the check on Bob.
      let calls = 0;
      const real = h.env.MEMBERSHIP_WORKER!;
      h.env.MEMBERSHIP_WORKER = {
        fetch: (input: RequestInfo, init?: RequestInit) =>
          ++calls === 1 ? real.fetch(input, init) : failingFetcher().fetch(input, init),
      } as unknown as Fetcher;
      const res = await send(h, ALICE, direct, alicePhone, [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
      ]);
      expect(res.status).toBe(503);
      expect(storedEverywhere(h)).toBe(0);
    });
  });

  // ── Between validation and delivery ───────────────────────

  describe("when the world moves between the check and the delivery", () => {
    it("a device revoked in that window takes nothing; everyone else gets the message", async () => {
      // The moment the first Mailbox is called, the device list has been
      // checked and found exact. Revoke Bob's phone right then.
      let revoked = false;
      h.mailboxes.intercept = async (call) => {
        if (call.path !== "/deliver" || revoked) return;
        revoked = true;
        h.mailboxes.intercept = null;
        const res = await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${bobPhone.id}`, BOB);
        expect(res.status).toBe(200);
      };

      const res = await send(h, ALICE, direct, alicePhone, [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
      ]);
      expect(res.status).toBe(201);
      const { data } = await json<Envelope<SendMessageResponse>>(res);
      expect(data.dropped).toEqual([bobPhone.id]);
      expect(data.envelopes.map((e) => e.deviceId)).toEqual([aliceLaptop.id]);
      expect(h.mailbox(bobPhone).count("envelopes")).toBe(0);
      expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(1);
    });

    it("a device registered in that window gets nothing from this send, and the next send must include it", async () => {
      let tablet: RegisteredDevice | null = null;
      h.mailboxes.intercept = async (call) => {
        if (call.path !== "/deliver" || tablet) return;
        h.mailboxes.intercept = null;
        tablet = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob tablet" });
      };

      const list = [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
      ];
      expect((await send(h, ALICE, direct, alicePhone, list)).status).toBe(201);
      expect(h.mailbox(tablet!).count("envelopes")).toBe(0);

      const next = await send(h, ALICE, direct, alicePhone, list);
      expect(next.status).toBe(409);
      expect((await json<ErrorBody<DeviceListMismatchDetails>>(next)).error.details.missing).toEqual([tablet!.id]);
    });

    it("a mailbox that cannot be reached twice: 502 naming what was and was not delivered", async () => {
      const bobName = `${ORG_A}/${bobPhone.uuid}`;
      h.mailboxes.intercept = (call) => {
        if (call.name === bobName && call.path === "/deliver") throw new Error("object unreachable");
      };
      const res = await send(h, ALICE, direct, alicePhone, [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
      ]);
      expect(res.status).toBe(502);
      const body = await json<ErrorBody<{ delivered: Array<{ deviceId: string }>; failed: string[] }>>(res);
      expect(body.error.code).toBe("delivery_incomplete");
      expect(body.error.details.failed).toEqual([bobPhone.id]);
      expect(body.error.details.delivered.map((d) => d.deviceId)).toEqual([aliceLaptop.id]);
      // Tried twice.
      expect(h.mailboxes.calls.filter((c) => c.name === bobName && c.path === "/deliver")).toHaveLength(2);
    });

    it("a mailbox that fails once is tried again and gets the envelope exactly once", async () => {
      const bobName = `${ORG_A}/${bobPhone.uuid}`;
      let failures = 0;
      h.mailboxes.intercept = (call) => {
        if (call.name === bobName && call.path === "/deliver" && failures++ === 0) throw new Error("blip");
      };
      const res = await send(h, ALICE, direct, alicePhone, [
        { to: bobPhone, text: "x" },
        { to: aliceLaptop, text: "x" },
      ]);
      expect(res.status).toBe(201);
      expect(h.mailbox(bobPhone).count("envelopes")).toBe(1);
    });
  });

  // ── Ephemeral ─────────────────────────────────────────────

  describe("ephemeral envelopes", () => {
    it("are pushed to an open socket and never stored", async () => {
      const socket = await connect(h, BOB, bobPhone);
      const res = await send(
        h,
        ALICE,
        direct,
        alicePhone,
        [
          { to: bobPhone, text: "typing", type: 9 },
          { to: aliceLaptop, text: "typing", type: 9 },
        ],
        { ephemeral: true },
      );
      expect(res.status).toBe(201);
      const { data } = await json<Envelope<SendMessageResponse>>(res);
      expect(data.envelopes).toEqual([]);

      const frame = socket.frames<{ type: string; envelope: Record<string, unknown> }>().find((f) => f.type === "ephemeral")!;
      expect(frame.envelope).toEqual({
        conversationId: direct,
        senderUserId: ALICE,
        senderDeviceId: alicePhone.id,
        senderDeviceNumber: 1,
        type: 9,
        ciphertext: ciphertext("typing"),
        sentAt: data.sentAt,
      });
      expect(frame.envelope).not.toHaveProperty("id");

      // Not for Bob, who was listening, and not for the laptop, which was not.
      expect(storedEverywhere(h)).toBe(0);
      expect(h.mailbox(bobPhone).state.alarmAt).toBeNull();
    });

    it("are simply gone for a device with no socket: nothing waits for it", async () => {
      await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "typing" }, { to: aliceLaptop, text: "typing" }], {
        ephemeral: true,
      });
      const socket = await connect(h, BOB, bobPhone);
      expect(socket.frames().map((f) => f.type)).toEqual(["hello"]);
      expect(socket.frames()[0]).toMatchObject({ pending: 0 });
    });

    it("follow the device-list rule like any other send", async () => {
      const res = await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "typing" }], { ephemeral: true });
      expect(res.status).toBe(409);
    });

    it("do not tell the sender whether anyone was listening", async () => {
      const listening = await connect(h, BOB, bobPhone);
      const body = [
        { to: bobPhone, text: "typing" },
        { to: aliceLaptop, text: "typing" },
      ];
      const withSocket = await json<Envelope<SendMessageResponse>>(await send(h, ALICE, direct, alicePhone, body, { ephemeral: true }));
      listening.close();
      const without = await json<Envelope<SendMessageResponse>>(await send(h, ALICE, direct, alicePhone, body, { ephemeral: true }));
      expect(Object.keys(withSocket.data).sort()).toEqual(Object.keys(without.data).sort());
      expect({ ...withSocket.data, sentAt: "" }).toEqual({ ...without.data, sentAt: "" });
    });
  });

  // ── Validation ────────────────────────────────────────────

  describe("validation", () => {
    const body = (overrides: Record<string, unknown> = {}, envelope: Record<string, unknown> = {}) => ({
      senderDeviceId: alicePhone.id,
      envelopes: [{ deviceId: bobPhone.id, type: 1, ciphertext: ciphertext("x"), ...envelope }],
      ...overrides,
    });

    it.each([
      ["no sender device", () => body({ senderDeviceId: undefined })],
      ["a malformed sender device", () => body({ senderDeviceId: "dev_nope" })],
      ["envelopes that are not a list", () => body({ envelopes: {} })],
      ["an envelope that is not an object", () => body({ envelopes: ["x"] })],
      ["a malformed device id", () => body({}, { deviceId: "bob" })],
      ["a type below 0", () => body({}, { type: -1 })],
      ["a type above 255", () => body({}, { type: 256 })],
      ["a fractional type", () => body({}, { type: 1.5 })],
      ["a type that is a string", () => body({}, { type: "1" })],
      ["no ciphertext", () => body({}, { ciphertext: undefined })],
      ["an empty ciphertext", () => body({}, { ciphertext: "" })],
      ["ciphertext that is not base64", () => body({}, { ciphertext: "not base64!" })],
      ["unpadded base64", () => body({}, { ciphertext: "eA" })],
      ["url-safe base64", () => body({}, { ciphertext: "-_-_" })],
      ["base64 with stray trailing bits (not canonical)", () => body({}, { ciphertext: "eB==" })],
      ["ephemeral that is not a boolean", () => body({ ephemeral: "yes" })],
    ])("answers 422 for %s", async (_label, make) => {
      const res = await h.call("POST", messagesPath(direct), ALICE, make());
      expect(res.status).toBe(422);
      expect((await json<ErrorBody>(res)).error.code).toBe("validation_failed");
      expect(storedEverywhere(h)).toBe(0);
    });

    it("answers 422 when a device is named twice", async () => {
      const res = await h.call("POST", messagesPath(direct), ALICE, {
        senderDeviceId: alicePhone.id,
        envelopes: [
          { deviceId: bobPhone.id, type: 1, ciphertext: ciphertext("a") },
          { deviceId: bobPhone.id, type: 1, ciphertext: ciphertext("b") },
        ],
      });
      expect(res.status).toBe(422);
    });

    it("takes a ciphertext of exactly 64 KiB and refuses one byte more", async () => {
      const exact = Buffer.alloc(MESSAGING_LIMITS.maxCiphertextBytes, 0xab).toString("base64");
      const over = Buffer.alloc(MESSAGING_LIMITS.maxCiphertextBytes + 1, 0xab).toString("base64");
      const make = (value: string) => ({
        senderDeviceId: alicePhone.id,
        envelopes: [
          { deviceId: bobPhone.id, type: 1, ciphertext: value },
          { deviceId: aliceLaptop.id, type: 1, ciphertext: value },
        ],
      });
      expect((await h.call("POST", messagesPath(direct), ALICE, make(over))).status).toBe(422);
      expect(storedEverywhere(h)).toBe(0);
      expect((await h.call("POST", messagesPath(direct), ALICE, make(exact))).status).toBe(201);
      const stored = h.mailbox(bobPhone).dump().envelopes![0]!.ciphertext as Uint8Array;
      expect(stored.byteLength).toBe(MESSAGING_LIMITS.maxCiphertextBytes);
    });

    it("refuses more envelopes than a send may carry", async () => {
      const envelopes = Array.from({ length: MESSAGING_LIMITS.maxEnvelopesPerSend + 1 }, (_, i) => ({
        deviceId: `dev_${String(i).padStart(32, "0")}`,
        type: 1,
        ciphertext: "eA==",
      }));
      const res = await h.call("POST", messagesPath(direct), ALICE, { senderDeviceId: alicePhone.id, envelopes });
      expect(res.status).toBe(422);
    });

    it("refuses a body over 4 MiB with 413 before reading it all", async () => {
      const res = await h.call("POST", messagesPath(direct), ALICE, "x".repeat(MESSAGING_LIMITS.maxSendBodyBytes + 1));
      expect(res.status).toBe(413);
    });

    it("answers 400 for a body that is not JSON", async () => {
      expect((await h.call("POST", messagesPath(direct), ALICE, "{nope")).status).toBe(400);
    });

    it("rejects methods the route does not have", async () => {
      expect((await h.call("GET", messagesPath(direct), ALICE)).status).toBe(405);
    });

    it("answers 503 when the mailbox namespace is not bound", async () => {
      delete h.env.MAILBOX;
      const res = await send(h, ALICE, direct, alicePhone, [{ to: bobPhone, text: "x" }, { to: aliceLaptop, text: "x" }]);
      expect(res.status).toBe(503);
    });
  });

  it("delivers what a receiving device needs, byte for byte", async () => {
    const socket = await connect(h, BOB, bobPhone);
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 0, 0]);
    await h.call("POST", messagesPath(direct), ALICE, {
      senderDeviceId: alicePhone.id,
      envelopes: [
        { deviceId: bobPhone.id, type: 255, ciphertext: bytes.toString("base64") },
        { deviceId: aliceLaptop.id, type: 0, ciphertext: bytes.toString("base64") },
      ],
    });
    const frame = socket.frames<{ type: string; envelope: ReceivedEnvelope }>().find((f) => f.type === "envelope")!;
    expect(Buffer.from(frame.envelope.ciphertext, "base64").equals(bytes)).toBe(true);
    expect(frame.envelope.type).toBe(255);
  });
});
