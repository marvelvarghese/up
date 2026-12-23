import {
  MAILBOX_CLOSE_CODES,
  MAILBOX_PING_FRAME,
  MAILBOX_PONG_FRAME,
  MESSAGING_LIMITS,
} from "@saas/contracts/messaging";
import type { AckEnvelopesResponse, MailboxServerFrame, ReceivedEnvelope, SendMessageResponse } from "@saas/contracts/messaging";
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
  createHarness,
  json,
  mintTicket,
  openDirect,
  registerDevice,
  send,
  settle,
  upgrade,
  type Harness,
  type RegisteredDevice,
} from "./helpers";
import type { FakeSocket } from "./mailbox-runtime";

// The Mailbox Durable Object, through the Worker's real routes: the socket,
// the ticket that opens it, acks, redelivery, ordering, expiry, revocation.
// Every event below reaches a NEWLY CONSTRUCTED Mailbox (./mailbox-runtime.ts),
// so nothing here can pass by remembering something in memory.

interface Envelope<T> {
  data: T;
}

const DAY = 86_400_000;
const devicePath = (device: RegisteredDevice, org = ORG_A_PUBLIC) => `/v1/organizations/${org}/devices/${device.id}`;

const envelopesIn = (socket: FakeSocket): ReceivedEnvelope[] =>
  socket
    .frames<MailboxServerFrame>()
    .filter((f): f is Extract<MailboxServerFrame, { type: "envelope" }> => f.type === "envelope")
    .map((f) => f.envelope);

const texts = (envelopes: ReceivedEnvelope[]): string[] =>
  envelopes.map((e) => Buffer.from(e.ciphertext, "base64").toString("utf8"));

describe("the Mailbox", () => {
  let h: Harness;
  let alice: RegisteredDevice;
  let bob: RegisteredDevice;
  let direct: string;
  let realNow: () => number;

  /** Alice sends Bob one message; returns its envelope id. */
  async function say(text: string): Promise<string> {
    const res = await send(h, ALICE, direct, alice, [{ to: bob, text }]);
    if (res.status !== 201) throw new Error(`say: ${res.status} ${await res.text()}`);
    return (await json<Envelope<SendMessageResponse>>(res)).data.envelopes[0]!.id;
  }

  beforeEach(async () => {
    realNow = Date.now;
    h = createHarness();
    alice = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    bob = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    direct = await openDirect(h, ALICE, BOB);
  });

  afterEach(() => {
    Date.now = realNow;
    h.close();
  });

  // ── Store, then deliver ───────────────────────────────────

  describe("an offline device", () => {
    it("has its envelopes stored, and gets them once when its socket opens, oldest first", async () => {
      const ids = [await say("one"), await say("two"), await say("three")];
      expect(h.mailbox(bob).count("envelopes")).toBe(3);

      const socket = await connect(h, BOB, bob);
      const frames = socket.frames<MailboxServerFrame>();
      // hello first, saying how many follow; then exactly those, in order.
      expect(frames[0]).toEqual({ v: 1, type: "hello", deviceId: bob.id, pending: 3 });
      expect(frames).toHaveLength(4);
      expect(envelopesIn(socket).map((e) => e.id)).toEqual(ids);
      expect(texts(envelopesIn(socket))).toEqual(["one", "two", "three"]);
    });

    it("gets the whole envelope: who, which device, which conversation, when", async () => {
      const id = await say("hello bob");
      const socket = await connect(h, BOB, bob);
      const [envelope] = envelopesIn(socket);
      expect(envelope).toEqual({
        id,
        conversationId: direct,
        senderUserId: ALICE,
        senderDeviceId: alice.id,
        senderDeviceNumber: 1,
        type: 1,
        ciphertext: ciphertext("hello bob"),
        receivedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as unknown as string,
      });
    });

    it("is not sent an acked envelope again", async () => {
      const first = await say("one");
      await say("two");
      const socket = await connect(h, BOB, bob);
      socket.send(JSON.stringify({ v: 1, type: "ack", ids: [first] }));
      socket.close();

      const again = await connect(h, BOB, bob);
      expect(again.frames()[0]).toMatchObject({ pending: 1 });
      expect(texts(envelopesIn(again))).toEqual(["two"]);
    });
  });

  // ── Live push ─────────────────────────────────────────────

  describe("a device with an open socket", () => {
    it("gets an envelope the moment it is sent, with no request of its own", async () => {
      const socket = await connect(h, BOB, bob);
      expect(socket.frames()).toHaveLength(1);

      const id = await say("live");
      // Nothing was polled: the frame is already there when the send returns.
      expect(envelopesIn(socket).map((e) => e.id)).toEqual([id]);
      expect(texts(envelopesIn(socket))).toEqual(["live"]);
      // Pushed AND stored: it is not deleted until it is acked.
      expect(h.mailbox(bob).count("envelopes")).toBe(1);
    });

    it("gets live envelopes after the backlog, never inside it", async () => {
      await say("stored 1");
      await say("stored 2");
      const socket = await connect(h, BOB, bob);
      await say("live 1");
      await say("live 2");
      expect(texts(envelopesIn(socket))).toEqual(["stored 1", "stored 2", "live 1", "live 2"]);
    });

    it("is pushed to by an object that kept nothing in memory", async () => {
      const socket = await connect(h, BOB, bob);
      const before = h.mailbox(bob).constructions;
      await say("a");
      await say("b");
      socket.send(JSON.stringify({ v: 1, type: "ack", ids: envelopesIn(socket).map((e) => e.id) }));
      // Three events, three fresh instances: each found the socket and the
      // rows through the runtime and the database alone.
      expect(h.mailbox(bob).constructions).toBe(before + 3);
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
    });

    it("survives a push to a socket that died: the envelope stays stored", async () => {
      const socket = await connect(h, BOB, bob);
      // The server end believes it is open; sending on it throws.
      const serverEnd = h.mailbox(bob).state.getWebSockets()[0]!;
      serverEnd.send = () => {
        throw new Error("broken pipe");
      };
      const id = await say("into the void");
      expect(envelopesIn(socket)).toEqual([]);
      expect(h.mailbox(bob).count("envelopes")).toBe(1);

      const again = await connect(h, BOB, bob);
      expect(envelopesIn(again).map((e) => e.id)).toEqual([id]);
    });
  });

  // ── Acks ──────────────────────────────────────────────────

  describe("acks", () => {
    it("over HTTP delete the envelopes named, and only those", async () => {
      const ids = [await say("one"), await say("two"), await say("three")];
      const res = await h.call("POST", `${devicePath(bob)}/acks`, BOB, { ids: [ids[0], ids[2]] });
      expect(res.status).toBe(200);
      expect((await json<Envelope<AckEnvelopesResponse>>(res)).data).toEqual({ acked: 2 });
      expect(h.mailbox(bob).dump().envelopes!.map((r) => `env_${String(r.id)}`)).toEqual([ids[1]]);
    });

    it("over the socket delete the envelopes named, with no reply", async () => {
      const socket = await connect(h, BOB, bob);
      const a = await say("one");
      const b = await say("two");
      const framesBefore = socket.frames().length;
      socket.send(JSON.stringify({ v: 1, type: "ack", ids: [a] }));
      expect(socket.frames()).toHaveLength(framesBefore);
      expect(h.mailbox(bob).dump().envelopes!.map((r) => `env_${String(r.id)}`)).toEqual([b]);
    });

    it("can be repeated, and ignore ids the mailbox does not hold", async () => {
      const id = await say("one");
      const unknown = `env_${"f".repeat(32)}`;
      const first = await json<Envelope<AckEnvelopesResponse>>(await h.call("POST", `${devicePath(bob)}/acks`, BOB, { ids: [id, unknown] }));
      const second = await json<Envelope<AckEnvelopesResponse>>(await h.call("POST", `${devicePath(bob)}/acks`, BOB, { ids: [id, unknown] }));
      expect([first.data.acked, second.data.acked]).toEqual([1, 0]);
    });

    it("cannot delete from another device's mailbox", async () => {
      const id = await say("for bob");
      // Alice acks Bob's envelope id against Bob's device: not hers.
      expect((await h.call("POST", `${devicePath(bob)}/acks`, ALICE, { ids: [id] })).status).toBe(404);
      // ... and against her own device: the id means nothing there.
      const own = await json<Envelope<AckEnvelopesResponse>>(await h.call("POST", `${devicePath(alice)}/acks`, ALICE, { ids: [id] }));
      expect(own.data.acked).toBe(0);
      expect(h.mailbox(bob).count("envelopes")).toBe(1);
    });

    it.each([
      ["no ids", {}],
      ["an empty list", { ids: [] }],
      ["an id that is not an envelope id", { ids: ["dev_" + "0".repeat(32)] }],
      ["an uppercase id", { ids: ["env_" + "A".repeat(32)] }],
      ["too many ids", { ids: Array.from({ length: 1001 }, (_, i) => `env_${String(i).padStart(32, "0")}`) }],
    ])("over HTTP answer 422 for %s", async (_label, body) => {
      expect((await h.call("POST", `${devicePath(bob)}/acks`, BOB, body)).status).toBe(422);
    });

    it("over HTTP need a session, a member, and a device that is not revoked", async () => {
      const id = await say("one");
      expect((await h.call("POST", `${devicePath(bob)}/acks`, null, { ids: [id] })).status).toBe(401);
      expect((await h.call("POST", `${devicePath(bob)}/acks`, CAROL, { ids: [id] })).status).toBe(404);
      await h.call("DELETE", devicePath(bob), BOB);
      expect((await h.call("POST", `${devicePath(bob)}/acks`, BOB, { ids: [id] })).status).toBe(404);
    });
  });

  // ── Redelivery and ordering ───────────────────────────────

  describe("redelivery", () => {
    it("sends every un-acked envelope again on each new connection, until it is acked", async () => {
      const ids = [await say("one"), await say("two")];

      const first = await connect(h, BOB, bob);
      expect(envelopesIn(first).map((e) => e.id)).toEqual(ids);
      first.close();

      const second = await connect(h, BOB, bob);
      expect(envelopesIn(second).map((e) => e.id)).toEqual(ids);
      second.send(JSON.stringify({ v: 1, type: "ack", ids }));
      second.close();

      const third = await connect(h, BOB, bob);
      expect(third.frames()).toEqual([{ v: 1, type: "hello", deviceId: bob.id, pending: 0 }]);
    });

    it("redelivers an envelope that was pushed live but never acked", async () => {
      const first = await connect(h, BOB, bob);
      const id = await say("pushed, not acked");
      expect(envelopesIn(first).map((e) => e.id)).toEqual([id]);
      first.close();
      const second = await connect(h, BOB, bob);
      expect(envelopesIn(second).map((e) => e.id)).toEqual([id]);
    });
  });

  describe("ordering", () => {
    it("assigns ids that only ever go up, in arrival order, even within one millisecond", async () => {
      Date.now = () => 1_800_000_000_000;
      const ids: string[] = [];
      for (let i = 0; i < 50; i++) ids.push(await say(`m${i}`));
      expect([...ids].sort()).toEqual(ids);
      expect(new Set(ids).size).toBe(50);

      const socket = await connect(h, BOB, bob);
      expect(texts(envelopesIn(socket))).toEqual(Array.from({ length: 50 }, (_, i) => `m${i}`));
    });

    it("keeps going up when the clock steps backwards", async () => {
      Date.now = () => 1_800_000_000_000;
      const later = await say("sent at t");
      Date.now = () => 1_700_000_000_000;
      const earlierClock = await say("sent after, by a clock that went back");
      expect(earlierClock > later).toBe(true);

      Date.now = realNow;
      const socket = await connect(h, BOB, bob);
      expect(envelopesIn(socket).map((e) => e.id)).toEqual([later, earlierClock]);
    });

    it("never reuses an id after the envelope that had it was acked", async () => {
      Date.now = () => 1_800_000_000_000;
      const first = await say("one");
      await h.call("POST", `${devicePath(bob)}/acks`, BOB, { ids: [first] });
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
      const second = await say("two");
      expect(second > first).toBe(true);
    });

    it("keeps order when sends from two people arrive at once", async () => {
      const group = await (async () => {
        const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations`, ALICE, { kind: "group", userIds: [BOB] });
        return (await json<Envelope<{ conversation: { id: string } }>>(res)).data.conversation.id;
      })();
      const alice2 = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "second" });
      const socket = await connect(h, BOB, bob);
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          i % 2 === 0
            ? send(h, ALICE, group, alice, [{ to: bob, text: `a${i}` }, { to: alice2, text: `a${i}` }])
            : send(h, ALICE, group, alice2, [{ to: bob, text: `b${i}` }, { to: alice, text: `b${i}` }]),
        ),
      );
      const received = envelopesIn(socket).map((e) => e.id);
      expect(received).toHaveLength(20);
      // The order frames arrived in is the order of their ids, and it is the
      // order a reconnect would replay them in.
      expect([...received].sort()).toEqual(received);
      socket.close();
      const replay = await connect(h, BOB, bob);
      expect(envelopesIn(replay).map((e) => e.id)).toEqual(received);
    });
  });

  // ── Expiry ────────────────────────────────────────────────

  describe("the thirty-day alarm", () => {
    it("is set when the first envelope is stored, thirty days out", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      expect(h.mailbox(bob).state.alarmAt).toBeNull();
      await say("one");
      expect(h.mailbox(bob).state.alarmAt).toBe(t0 + MESSAGING_LIMITS.envelopeRetentionDays * DAY);
      // A second envelope does not push the alarm back.
      Date.now = () => t0 + DAY;
      await say("two");
      expect(h.mailbox(bob).state.alarmAt).toBe(t0 + 30 * DAY);
    });

    it("drops envelopes older than thirty days, keeps the rest, and sleeps until the next is due", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      await say("old");
      Date.now = () => t0 + 10 * DAY;
      const kept = await say("newer");

      Date.now = () => t0 + 30 * DAY;
      await h.mailbox(bob).fireAlarm();

      expect(h.mailbox(bob).dump().envelopes!.map((r) => `env_${String(r.id)}`)).toEqual([kept]);
      expect(h.mailbox(bob).state.alarmAt).toBe(t0 + 40 * DAY);

      const socket = await connect(h, BOB, bob);
      expect(texts(envelopesIn(socket))).toEqual(["newer"]);
    });

    it("keeps an envelope that is one millisecond short of thirty days", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      await say("almost");
      Date.now = () => t0 + 30 * DAY - 1;
      await h.mailbox(bob).fireAlarm();
      expect(h.mailbox(bob).count("envelopes")).toBe(1);
      expect(h.mailbox(bob).state.alarmAt).toBe(t0 + 30 * DAY);
    });

    it("does not set another alarm once the mailbox is empty", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      await say("only");
      Date.now = () => t0 + 31 * DAY;
      await h.mailbox(bob).fireAlarm();
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
      expect(h.mailbox(bob).state.alarmAt).toBeNull();
    });

    it("clears out expired tickets too", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      await mintTicket(h, BOB, bob);
      expect(h.mailbox(bob).count("tickets")).toBe(1);
      Date.now = () => t0 + DAY;
      await h.mailbox(bob).fireAlarm();
      expect(h.mailbox(bob).count("tickets")).toBe(0);
    });
  });

  describe("the mailbox cap", () => {
    it("drops the oldest envelopes once a mailbox holds the maximum", async () => {
      // Fill the mailbox directly to just under the cap, then send through the route.
      const object = h.mailbox(bob);
      await say("the very first");
      const insert = object.db.prepare(
        `INSERT INTO envelopes (id, conversation_id, sender_user_id, sender_device_id, sender_device_number, type, ciphertext, received_at)
         VALUES (?, 'cnv', 'usr', 'dev', 1, 1, x'00', 1)`,
      );
      const first = String(object.dump().envelopes![0]!.id);
      for (let i = 1; i < MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox; i++) {
        insert.run((BigInt(`0x${first}`) + BigInt(i)).toString(16).padStart(32, "0"));
      }
      object.db.prepare("UPDATE mailbox_state SET value = ? WHERE key = 'last_envelope_id'").run(
        (BigInt(`0x${first}`) + BigInt(MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox)).toString(16).padStart(32, "0"),
      );
      expect(object.count("envelopes")).toBe(MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox);

      const newest = await say("one more");
      expect(object.count("envelopes")).toBe(MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox);
      expect(object.count("envelopes", `id = '${first}'`)).toBe(0);
      expect(object.count("envelopes", `id = '${newest.slice(4)}'`)).toBe(1);
    });
  });

  // ── One sender's share, bytes, and pages (HD-9) ───────────

  describe("HD-9: the mailbox's shares", () => {
    /** Put `n` stored envelopes from `sender` straight into Bob's mailbox, each recorded as `size` bytes. */
    function stock(sender: string, n: number, size = 1): string[] {
      const object = h.mailbox(bob);
      const last = object.db.prepare("SELECT value FROM mailbox_state WHERE key = 'last_envelope_id'").get() as { value: string } | undefined;
      let next = last ? BigInt(`0x${last.value}`) : BigInt(`0x${Date.now().toString(16).padStart(12, "0")}${"0".repeat(20)}`);
      const insert = object.db.prepare(
        `INSERT INTO envelopes (id, conversation_id, sender_user_id, sender_device_id, sender_device_number, type, ciphertext, received_at, size)
         VALUES (?, 'cnv', ?, 'dev', 1, 1, x'00', ?, ?)`,
      );
      const ids: string[] = [];
      object.db.exec("BEGIN");
      for (let i = 0; i < n; i++) {
        next += 1n;
        const id = next.toString(16).padStart(32, "0");
        insert.run(id, sender, Date.now(), size);
        ids.push(`env_${id}`);
      }
      object.db.exec("COMMIT");
      object.db
        .prepare("INSERT INTO mailbox_state (key, value) VALUES ('last_envelope_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .run(next.toString(16).padStart(32, "0"));
      return ids;
    }

    it("past one sender's share, drops that sender's oldest and nobody else's", async () => {
      const object = h.mailbox(bob);
      await say("so the mailbox exists");
      const others = stock("usr_someone_else", 40);
      const mine = stock(ALICE, MESSAGING_LIMITS.maxPendingEnvelopesPerSender - 1);
      expect(object.count("envelopes", `sender_user_id = '${ALICE}'`)).toBe(MESSAGING_LIMITS.maxPendingEnvelopesPerSender);

      const newest = await say("one more");
      const second = await say("and another");
      expect(object.count("envelopes", `sender_user_id = '${ALICE}'`)).toBe(MESSAGING_LIMITS.maxPendingEnvelopesPerSender);
      expect(object.count("envelopes", "sender_user_id = 'usr_someone_else'")).toBe(others.length);
      // The two oldest of the sender's own went; the newest stayed.
      expect(object.count("envelopes", `id = '${mine[0]!.slice(4)}'`)).toBe(0);
      expect(object.count("envelopes", `id = '${mine[1]!.slice(4)}'`)).toBe(1);
      expect(object.count("envelopes", `id IN ('${newest.slice(4)}', '${second.slice(4)}')`)).toBe(2);
    });

    it("holds one sender to a share of the bytes, and the mailbox to a total", async () => {
      const object = h.mailbox(bob);
      await say("so the mailbox exists");
      const MIB = 1024 * 1024;
      const others = stock("usr_someone_else", 3, MIB);
      const perSender = MESSAGING_LIMITS.maxPendingBytesPerSender / MIB;
      const mine = stock(ALICE, perSender, MIB);

      await say("tips the sender over");
      // Oldest of the sender's own first (the first `say`, then the megabytes) until the rest fits.
      expect(object.count("envelopes", `id = '${mine[0]!.slice(4)}'`)).toBe(0);
      expect(object.count("envelopes", `id = '${mine[1]!.slice(4)}'`)).toBe(1);
      expect(object.count("envelopes", "sender_user_id = 'usr_someone_else'")).toBe(others.length);
      const bytes = (where: string) =>
        Number((object.db.prepare(`SELECT COALESCE(SUM(size), 0) AS n FROM envelopes WHERE ${where}`).get() as { n: number }).n);
      expect(bytes(`sender_user_id = '${ALICE}'`)).toBeLessThanOrEqual(MESSAGING_LIMITS.maxPendingBytesPerSender);

      // Many senders, each within their share, still cannot take the mailbox past its total.
      const total = MESSAGING_LIMITS.maxPendingBytesPerMailbox / MIB;
      for (let i = 0; i < total / 4 + 1; i++) stock(`usr_crowd_${i}`, 4, MIB);
      await say("tips the mailbox over");
      expect(bytes("1 = 1")).toBeLessThanOrEqual(MESSAGING_LIMITS.maxPendingBytesPerMailbox);
      expect(object.count("envelopes", "sender_user_id = 'usr_someone_else'")).toBe(0);
      expect(texts(envelopesIn(await connect(h, BOB, bob))).at(-1)).toBe("tips the mailbox over");
    }, 60_000);

    it("records each envelope's size as the bytes it stored", async () => {
      await say("12345");
      const [row] = h.mailbox(bob).dump().envelopes!;
      expect(Number(row!.size)).toBe(5);
    });

    it("sends a long backlog a page at a time, the next as the device acknowledges", async () => {
      const page = MESSAGING_LIMITS.backlogPageSize;
      await say("first of all");
      const stocked = stock("usr_someone_else", page * 2 + 99);
      const total = stocked.length + 1;

      const socket = await connect(h, BOB, bob);
      expect(socket.frames<MailboxServerFrame>()[0]).toMatchObject({ type: "hello", pending: total });
      expect(envelopesIn(socket)).toHaveLength(page);

      // A message that arrives meanwhile is stored and waits its turn: nothing is sent out of order.
      const live = await say("live, behind the backlog");
      expect(envelopesIn(socket)).toHaveLength(page);

      // Acknowledge 100: exactly 100 more arrive.
      const ack = (ids: string[]) => socket.send(JSON.stringify({ v: 1, type: "ack", ids }));
      ack(envelopesIn(socket).slice(0, 100).map((e) => e.id));
      expect(envelopesIn(socket)).toHaveLength(page + 100);

      // Acknowledge whatever has arrived until nothing is left: everything came once, in order, the live one last.
      for (let round = 0; round < 20 && h.mailbox(bob).count("envelopes") > 0; round++) {
        const seen = envelopesIn(socket).map((e) => e.id);
        for (let i = 0; i < seen.length; i += MESSAGING_LIMITS.maxAckIds) ack(seen.slice(i, i + MESSAGING_LIMITS.maxAckIds));
      }
      const ids = envelopesIn(socket).map((e) => e.id);
      expect(ids).toHaveLength(total + 1);
      expect(new Set(ids).size).toBe(total + 1);
      expect([...ids].sort()).toEqual(ids);
      expect(ids.at(-1)).toBe(live);
      expect(h.mailbox(bob).count("envelopes")).toBe(0);

      // Caught up: the next message is pushed at once.
      const after = await say("live again");
      expect(envelopesIn(socket).at(-1)!.id).toBe(after);
    }, 60_000);

    it("starts a new connection from the oldest unacknowledged envelope again", async () => {
      const page = MESSAGING_LIMITS.backlogPageSize;
      await say("first of all");
      stock("usr_someone_else", page + 10);
      const first = await connect(h, BOB, bob);
      const got = envelopesIn(first).map((e) => e.id);
      first.send(JSON.stringify({ v: 1, type: "ack", ids: got.slice(0, 5) }));
      first.close();

      const second = await connect(h, BOB, bob);
      expect(second.frames<MailboxServerFrame>()[0]).toMatchObject({ pending: page + 6 });
      expect(envelopesIn(second)).toHaveLength(page);
      expect(envelopesIn(second)[0]!.id).toBe(got[5]);
    });
  });

  // ── The socket's lock ─────────────────────────────────────

  describe("socket tickets", () => {
    it("are 256 random bits, expire within thirty seconds, and are stored only as a hash", async () => {
      const before = Date.now();
      const { response, ticket, expiresAt } = await mintTicket(h, BOB, bob);
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const ttl = Date.parse(expiresAt!) - before;
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(MESSAGING_LIMITS.socketTicketTtlSeconds * 1000 + 50);

      const rows = h.mailbox(bob).dump().tickets!;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: BOB, org_id: ORG_A });
      expect(String(rows[0]!.hash)).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows)).not.toContain(ticket!);
      // Nor is it anywhere in the database.
      expect(JSON.stringify(h.database.db.prepare("SELECT * FROM messaging_devices").all())).not.toContain(ticket!);
    });

    it("are different every time", async () => {
      const a = await mintTicket(h, BOB, bob);
      const b = await mintTicket(h, BOB, bob);
      expect(a.ticket).not.toBe(b.ticket);
    });

    it("are only given to the device's owner", async () => {
      // Alice is a member of the workspace and in a conversation with Bob. It is still not her device.
      expect((await mintTicket(h, ALICE, bob)).response.status).toBe(404);
      expect((await mintTicket(h, CAROL, bob)).response.status).toBe(404);
      expect((await h.call("POST", `${devicePath(bob)}/socket-tickets`, null)).status).toBe(401);
      expect((await h.call("POST", `${devicePath(bob)}/socket-tickets`, "sp_key", undefined, "service_principal")).status).toBe(403);
      expect(h.mailbox(bob).count("tickets")).toBe(0);
    });

    it("are not given for a revoked device, or through another workspace", async () => {
      h.directory.add(ORG_B, BOB);
      expect((await mintTicket(h, BOB, bob, ORG_B_PUBLIC)).response.status).toBe(404);
      await h.call("DELETE", devicePath(bob), BOB);
      expect((await mintTicket(h, BOB, bob)).response.status).toBe(404);
    });

    it("keep at most a handful outstanding per device", async () => {
      for (let i = 0; i < 20; i++) await mintTicket(h, BOB, bob);
      expect(h.mailbox(bob).count("tickets")).toBe(8);
    });

    it("record that the device was seen", async () => {
      const before = h.database.db.prepare("SELECT last_seen_at FROM messaging_devices WHERE id = ?").get(bob.uuid) as { last_seen_at: string };
      await new Promise((done) => setTimeout(done, 5));
      await mintTicket(h, BOB, bob);
      const after = h.database.db.prepare("SELECT last_seen_at FROM messaging_devices WHERE id = ?").get(bob.uuid) as { last_seen_at: string };
      expect(after.last_seen_at > before.last_seen_at).toBe(true);
    });
  });

  describe("opening the socket", () => {
    it("answers 101 with the socket and selects up.v1, never echoing the ticket", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      const { response, socket } = await upgrade(h, bob, `up.v1, up.ticket.${ticket}`);
      expect(response.status).toBe(101);
      expect(response.headers.get("sec-websocket-protocol")).toBe("up.v1");
      expect(socket).not.toBeNull();
      // Used: the hash is gone.
      expect(h.mailbox(bob).count("tickets")).toBe(0);
    });

    it("refuses a ticket used a second time", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      const first = await upgrade(h, bob, `up.v1, up.ticket.${ticket}`);
      const second = await upgrade(h, bob, `up.v1, up.ticket.${ticket}`);
      expect([first.response.status, second.response.status]).toEqual([101, 401]);
      // The refused attempt did not disturb the socket that is open.
      await say("still connected");
      expect(texts(envelopesIn(first.socket!))).toEqual(["still connected"]);
    });

    it("lets only one of two simultaneous attempts with the same ticket through", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      const attempts = await Promise.all(
        Array.from({ length: 5 }, () => upgrade(h, bob, `up.v1, up.ticket.${ticket}`)),
      );
      expect(attempts.map((a) => a.response.status).sort()).toEqual([101, 401, 401, 401, 401]);
    });

    it("refuses an expired ticket", async () => {
      const t0 = 1_800_000_000_000;
      Date.now = () => t0;
      const { ticket } = await mintTicket(h, BOB, bob);
      Date.now = () => t0 + MESSAGING_LIMITS.socketTicketTtlSeconds * 1000;
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
      Date.now = () => t0 + MESSAGING_LIMITS.socketTicketTtlSeconds * 1000 - 1;
      const { ticket: fresh } = await mintTicket(h, BOB, bob);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${fresh}`)).response.status).toBe(101);
    });

    it("refuses a ticket minted for a different device, even one of the same member's", async () => {
      const bobLaptop = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "laptop" });
      const { ticket } = await mintTicket(h, BOB, bobLaptop);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
      // It still opens the device it was minted for.
      expect((await upgrade(h, bobLaptop, `up.v1, up.ticket.${ticket}`)).response.status).toBe(101);
    });

    it("refuses someone else's ticket: Alice's cannot open Bob's device", async () => {
      const { ticket } = await mintTicket(h, ALICE, alice);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
      expect(h.mailbox(bob).state.getWebSockets()).toHaveLength(0);
    });

    it("refuses a ticket presented under another workspace", async () => {
      h.directory.add(ORG_B, BOB);
      const { ticket } = await mintTicket(h, BOB, bob);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`, ORG_B_PUBLIC)).response.status).toBe(401);
    });

    it.each([
      ["no subprotocol at all", () => null],
      ["no ticket", () => "up.v1"],
      ["a ticket without up.v1", (t: string) => `up.ticket.${t}`],
      ["two tickets", (t: string) => `up.v1, up.ticket.${t}, up.ticket.${t}`],
      ["a ticket of the wrong shape", () => "up.v1, up.ticket.short"],
      ["a ticket nobody minted", () => `up.v1, up.ticket.${"A".repeat(43)}`],
      ["the right ticket in a bearer-looking protocol", (t: string) => `up.v1, bearer.${t}`],
    ])("answers 401 for %s", async (_label, protocols) => {
      const { ticket } = await mintTicket(h, BOB, bob);
      const { response } = await upgrade(h, bob, protocols(ticket!));
      expect(response.status).toBe(401);
      expect(h.mailbox(bob).state.getWebSockets()).toHaveLength(0);
    });

    it("answers the same 401 for a device that does not exist", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      const unknown = await upgrade(h, `dev_${"0".repeat(32)}`, `up.v1, up.ticket.${ticket}`);
      const wrongTicket = await upgrade(h, bob, `up.v1, up.ticket.${"B".repeat(43)}`);
      expect(unknown.response.status).toBe(401);
      expect(await unknown.response.json()).toEqual(await wrongTicket.response.json());
    });

    it("refuses a device revoked after its ticket was minted", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      await h.call("DELETE", devicePath(bob), BOB);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
    });

    it("refuses a member removed from the workspace after their ticket was minted", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      h.directory.remove(ORG_A, BOB);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
    });

    it("answers 426 to a plain GET, and 405 to anything else", async () => {
      const plain = await h.call("GET", `${devicePath(bob)}/socket`, BOB);
      expect(plain.status).toBe(426);
      expect((await h.call("POST", `${devicePath(bob)}/socket`, BOB)).status).toBe(405);
    });

    it("ignores an actor header: a session does not open a socket, a ticket does", async () => {
      const res = await h.call("GET", `${devicePath(bob)}/socket`, BOB);
      expect(res.status).not.toBe(101);
    });
  });

  describe("one live socket per device", () => {
    it("a new connection replaces the old one, which is closed with 4001", async () => {
      const first = await connect(h, BOB, bob);
      const second = await connect(h, BOB, bob);
      expect(first.closedByPeer).toEqual({ code: MAILBOX_CLOSE_CODES.REPLACED, reason: "replaced by a newer connection" });
      expect(second.closedByPeer).toBeNull();

      await settle();
      expect(h.mailbox(bob).state.getWebSockets()).toHaveLength(1);

      await say("to whoever is connected");
      expect(envelopesIn(first)).toEqual([]);
      expect(texts(envelopesIn(second))).toEqual(["to whoever is connected"]);
    });

    it("pushes to the new socket even before the old one has finished closing", async () => {
      const first = await connect(h, BOB, bob);
      const { ticket } = await mintTicket(h, BOB, bob);
      // No settle between the upgrade and the send: the closed socket is still listed.
      const opened = upgrade(h, bob, `up.v1, up.ticket.${ticket}`);
      const [second] = await Promise.all([opened, Promise.resolve()]);
      await say("right away");
      expect(texts(envelopesIn(second.socket!))).toEqual(["right away"]);
      expect(envelopesIn(first)).toEqual([]);
    });

    it("two devices of one member each have their own socket and their own mailbox", async () => {
      const bobLaptop = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "laptop" });
      const phone = await connect(h, BOB, bob);
      const laptop = await connect(h, BOB, bobLaptop);
      expect(phone.closedByPeer).toBeNull();

      await send(h, ALICE, direct, alice, [
        { to: bob, text: "for the phone" },
        { to: bobLaptop, text: "for the laptop" },
      ]);
      expect(texts(envelopesIn(phone))).toEqual(["for the phone"]);
      expect(texts(envelopesIn(laptop))).toEqual(["for the laptop"]);
    });
  });

  // ── Frames ────────────────────────────────────────────────

  describe("frames", () => {
    it("answers the keepalive ping without waking the mailbox", async () => {
      const socket = await connect(h, BOB, bob);
      const before = h.mailbox(bob).constructions;
      socket.send(MAILBOX_PING_FRAME);
      expect(socket.received.at(-1)).toBe(MAILBOX_PONG_FRAME);
      expect(h.mailbox(bob).constructions).toBe(before);
    });

    it("answers a ping spelled differently too, by waking up", async () => {
      const socket = await connect(h, BOB, bob);
      socket.send(JSON.stringify({ type: "ping", v: 1 }));
      expect(socket.frames().at(-1)).toEqual({ v: 1, type: "pong" });
    });

    it.each([
      ["text that is not JSON", "hello", "invalid_frame"],
      ["JSON that is not an object", "[1,2]", "invalid_frame"],
      ["a frame with no version", JSON.stringify({ type: "ack", ids: [] }), "unsupported_version"],
      ["a frame from the future", JSON.stringify({ v: 2, type: "ack", ids: [] }), "unsupported_version"],
      ["an unknown type", JSON.stringify({ v: 1, type: "send", ciphertext: "x" }), "invalid_frame"],
      ["an ack without ids", JSON.stringify({ v: 1, type: "ack" }), "invalid_frame"],
      ["a frame that is too large", JSON.stringify({ v: 1, type: "ack", ids: ["x".repeat(70_000)] }), "frame_too_large"],
    ])("answers %s with an error frame and stays open", async (_label, frame, code) => {
      const socket = await connect(h, BOB, bob);
      await say("kept");
      socket.send(frame);
      expect(socket.frames().at(-1)).toMatchObject({ v: 1, type: "error", code });
      expect(socket.closedByPeer).toBeNull();
      expect(h.mailbox(bob).count("envelopes")).toBe(1);
    });

    it("cannot be used to send: a device only acks and pings", async () => {
      const bobSocket = await connect(h, BOB, bob);
      const aliceSocket = await connect(h, ALICE, alice);
      bobSocket.send(
        JSON.stringify({ v: 1, type: "envelope", envelope: { conversationId: direct, ciphertext: ciphertext("forged") } }),
      );
      expect(envelopesIn(aliceSocket)).toEqual([]);
      expect(h.mailbox(alice).count("envelopes")).toBe(0);
    });

    it("finishes the handshake when the device closes", async () => {
      const socket = await connect(h, BOB, bob);
      socket.close(1000, "going away");
      expect(socket.closedByPeer).toEqual({ code: 1000, reason: "going away" });
      expect(h.mailbox(bob).state.getWebSockets()).toHaveLength(0);
    });
  });

  // ── Revocation ────────────────────────────────────────────

  describe("revoking a device", () => {
    it("closes its socket with 4002 and deletes everything in its mailbox", async () => {
      await say("stored before the socket opened");
      const socket = await connect(h, BOB, bob);
      await say("pushed, never acked");
      await mintTicket(h, BOB, bob);
      expect(h.mailbox(bob).count("envelopes")).toBe(2);

      const res = await h.call("DELETE", devicePath(bob), BOB);
      expect(res.status).toBe(200);

      expect(socket.closedByPeer).toEqual({ code: MAILBOX_CLOSE_CODES.REVOKED, reason: "device revoked" });
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
      expect(h.mailbox(bob).count("tickets")).toBe(0);
      expect(h.mailbox(bob).state.alarmAt).toBeNull();
      await settle();
      expect(h.mailbox(bob).state.getWebSockets()).toHaveLength(0);
    });

    it("leaves the mailbox closed for good: nothing is stored, no ticket, no socket", async () => {
      const { ticket } = await mintTicket(h, BOB, bob);
      await h.call("DELETE", devicePath(bob), BOB);

      // Straight at the object, past every check the Worker makes first.
      const stub = h.env.MAILBOX!.get(h.env.MAILBOX!.idFromName(`${ORG_A}/${bob.uuid}`));
      const deliver = await stub.fetch("https://mailbox.internal/deliver", {
        method: "POST",
        body: JSON.stringify({
          conversationId: direct,
          senderUserId: ALICE,
          senderDeviceId: alice.id,
          senderDeviceNumber: 1,
          type: 1,
          ciphertext: ciphertext("too late"),
          sentAt: Date.now(),
          ephemeral: false,
        }),
      });
      expect(deliver.status).toBe(410);
      const storeTicket = await stub.fetch("https://mailbox.internal/tickets", {
        method: "POST",
        body: JSON.stringify({ hash: "0".repeat(64), userId: BOB, orgId: ORG_A, expiresAt: Date.now() + 1000 }),
      });
      expect(storeTicket.status).toBe(410);
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
      expect(h.mailbox(bob).count("tickets")).toBe(0);
      expect((await upgrade(h, bob, `up.v1, up.ticket.${ticket}`)).response.status).toBe(401);
    });

    it("does not touch anyone else's mailbox or socket", async () => {
      const aliceSocket = await connect(h, ALICE, alice);
      await send(h, BOB, direct, bob, [{ to: alice, text: "for alice" }]);
      await h.call("DELETE", devicePath(bob), BOB);
      expect(aliceSocket.closedByPeer).toBeNull();
      expect(h.mailbox(alice).count("envelopes")).toBe(1);
    });

    it("can be repeated, and asks the mailbox again each time", async () => {
      await h.call("DELETE", devicePath(bob), BOB);
      const again = await h.call("DELETE", devicePath(bob), BOB);
      expect(again.status).toBe(200);
      expect(h.mailboxes.calls.filter((c) => c.path === "/revoke")).toHaveLength(2);
    });

    it("answers 503 when the mailbox cannot be reached, with the device already revoked, and a retry finishes the job", async () => {
      await say("pending");
      const socket = await connect(h, BOB, bob);
      h.mailboxes.intercept = (call) => {
        if (call.path === "/revoke") throw new Error("object unreachable");
      };
      const failed = await h.call("DELETE", devicePath(bob), BOB);
      expect(failed.status).toBe(503);
      expect(h.database.count("messaging_devices", `id = '${bob.uuid}' AND revoked_at IS NOT NULL`)).toBe(1);
      // Already out of every device list, although its mailbox has not been emptied yet.
      const stale = await send(h, ALICE, direct, alice, [{ to: bob, text: "x" }]);
      expect(stale.status).toBe(409);

      h.mailboxes.intercept = null;
      expect((await h.call("DELETE", devicePath(bob), BOB)).status).toBe(200);
      expect(socket.closedByPeer?.code).toBe(MAILBOX_CLOSE_CODES.REVOKED);
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
    });

    it("also empties the mailboxes of devices revoked by a replaced identity", async () => {
      await say("for the old identity");
      const socket = await connect(h, BOB, bob);
      const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices`, BOB, {
        ...(await import("./helpers")).registration({ identity: 77, replaceIdentity: true }),
      });
      expect(res.status).toBe(201);
      expect(socket.closedByPeer?.code).toBe(MAILBOX_CLOSE_CODES.REVOKED);
      expect(h.mailbox(bob).count("envelopes")).toBe(0);
    });
  });
});
