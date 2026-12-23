import { randomBytes } from "node:crypto";
import type { RegisterDeviceRequest, SendMessageResponse } from "@saas/contracts/messaging";
import {
  ALICE,
  BOB,
  ORG_A,
  ORG_A_PUBLIC,
  connect,
  createGroup,
  createHarness,
  json,
  openDirect,
  registration,
  type Harness,
  type RegisteredDevice,
} from "./helpers";
import type { FakeSocket } from "./mailbox-runtime";
import { sweepExpiredStatus } from "@messaging-worker/scheduled";

// The promise this product makes, checked against storage itself.
//
// After a whole exchange (devices, a direct conversation, a group, messages
// both ways, a typing indicator, membership changes, acks), this test reads
// EVERY row of EVERY table in the database and EVERY row of EVERY table in
// every Mailbox, and accounts for every cell:
//
//   - the only message content anywhere is the exact ciphertext bytes that
//     were sent, in the `ciphertext` column of a recipient's Mailbox, and
//     only until that device acks them;
//   - every other cell in the messaging tables and the Mailboxes is an id, a
//     kind, a role, a type, a number or a timestamp, or one of the public
//     keys and device names that registration uploaded;
//   - nothing the test sent as a message appears anywhere else in the
//     database: not in the audit trail, not in any other table.
//
// The server never sees plaintext, so what stands in for it here is the
// ciphertext: random bytes around a marker no other value contains. If those
// bytes show up anywhere they should not be, in any encoding, this fails.
//
// Status (UP7) is in the exchange too: Alice posts an encrypted Status item
// and sends its key to every member device as an ordinary message. The item's
// ciphertext may be in exactly one place, `messaging_status_items.ciphertext`
// of its own row, until it expires; its key travels like any message.

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const MARKER = "PLAINTEXT-WOULD-BE-HERE";
const STATUS_MARKER = "STATUS-PLAINTEXT-WOULD-BE-HERE";

interface Sent {
  bytes: Buffer;
  type: number;
  to: string;
  ephemeral: boolean;
  id: string | null;
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A cell, in every form a careless write could have stored message bytes in. */
function forms(value: unknown): string[] {
  if (value instanceof Uint8Array) {
    const buffer = Buffer.from(value);
    return [buffer.toString("latin1"), buffer.toString("base64"), buffer.toString("hex")];
  }
  return [String(value)];
}

describe("what the server holds after a conversation", () => {
  let h: Harness;
  const registrations = new Map<string, RegisterDeviceRequest>();
  const sent: Sent[] = [];
  let devices: { alicePhone: RegisteredDevice; aliceLaptop: RegisteredDevice; bobPhone: RegisteredDevice; davePhone: RegisteredDevice };
  let direct: string;
  let group: string;
  /** The Status item Alice posted: its ciphertext and its id. */
  let status: { bytes: Buffer; id: string };

  async function register(user: string, key: string, identity: number): Promise<RegisteredDevice> {
    const request = registration({ identity, name: `${key} browser`, oneTime: 3, kyberOneTime: 3 });
    const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices`, user, request);
    expect(res.status).toBe(201);
    const id = (await json<{ data: { device: { id: string } } }>(res)).data.device.id;
    const hex = id.slice(4);
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    registrations.set(uuid, request);
    return { id, uuid };
  }

  /** Send one message: a distinct ciphertext for every recipient device. */
  async function post(sender: string, conversation: string, from: RegisteredDevice, to: RegisteredDevice[], ephemeral = false) {
    const envelopes = to.map((device, i) => {
      const bytes = Buffer.concat([randomBytes(40), Buffer.from(MARKER), randomBytes(40 + i)]);
      const entry: Sent = { bytes, type: 1 + (sent.length % 4), to: device.uuid, ephemeral, id: null };
      sent.push(entry);
      return { entry, body: { deviceId: device.id, type: entry.type, ciphertext: bytes.toString("base64") } };
    });
    const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${conversation}/messages`, sender, {
      senderDeviceId: from.id,
      envelopes: envelopes.map((e) => e.body),
      ...(ephemeral ? { ephemeral: true } : {}),
    });
    expect(res.status).toBe(201);
    const { data } = await json<{ data: SendMessageResponse }>(res);
    for (const stored of data.envelopes) {
      envelopes.find((e) => e.body.deviceId === stored.deviceId)!.entry.id = stored.id;
    }
  }

  /** Every line the Worker and its Mailboxes logged during the exchange (HD-4). */
  const logged: string[] = [];
  const restoreConsole: Array<() => void> = [];

  beforeAll(async () => {
    for (const level of ["log", "info", "warn", "error"] as const) {
      // eslint-disable-next-line no-console -- capturing the Worker's own log lines (HD-4)
      const original = console[level];
      // eslint-disable-next-line no-console -- see above
      console[level] = (...args: unknown[]) => {
        logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      };
      restoreConsole.push(() => {
        // eslint-disable-next-line no-console -- see above
        console[level] = original;
      });
    }
    h = createHarness();
    h.directory.add(ORG_A, DAVE);
    devices = {
      alicePhone: await register(ALICE, "alicePhone", 1),
      aliceLaptop: await register(ALICE, "aliceLaptop", 1),
      bobPhone: await register(BOB, "bobPhone", 2),
      davePhone: await register(DAVE, "davePhone", 4),
    };
    const { alicePhone, aliceLaptop, bobPhone, davePhone } = devices;

    // Bob fetches Alice's bundles (as a client starting a session would).
    await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/members/${ALICE}/prekey-bundles`, BOB);

    direct = await openDirect(h, ALICE, BOB);
    group = await createGroup(h, ALICE, [BOB, DAVE]);

    // Bob is online; everyone else is not.
    const bobSocket: FakeSocket = await connect(h, BOB, bobPhone);

    await post(ALICE, direct, alicePhone, [bobPhone, aliceLaptop]);
    await post(BOB, direct, bobPhone, [alicePhone, aliceLaptop]);
    await post(ALICE, direct, aliceLaptop, [bobPhone, alicePhone]);
    await post(ALICE, group, alicePhone, [aliceLaptop, bobPhone, davePhone]);
    await post(DAVE, group, davePhone, [alicePhone, aliceLaptop, bobPhone]);
    // A typing indicator.
    await post(ALICE, direct, alicePhone, [bobPhone, aliceLaptop], true);

    // Alice posts a Status item, then sends its key to every member device as
    // an ordinary message (the server cannot tell the two kinds apart).
    const statusBytes = Buffer.concat([randomBytes(64), Buffer.from(STATUS_MARKER), randomBytes(64)]);
    const posted = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/status`, ALICE, {
      authorDeviceId: alicePhone.id,
      ciphertext: statusBytes.toString("base64"),
    });
    expect(posted.status).toBe(201);
    status = { bytes: statusBytes, id: (await json<{ data: { status: { id: string } } }>(posted)).data.status.id };
    await post(ALICE, group, alicePhone, [aliceLaptop, bobPhone, davePhone]);
    // Bob views it, and tells Alice so with another ordinary message.
    expect((await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/status/${status.id}`, BOB)).status).toBe(200);
    await post(BOB, direct, bobPhone, [alicePhone, aliceLaptop]);

    // Membership changes, which are audited.
    await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${group}/members`, ALICE, { remove: [DAVE] });
    await post(ALICE, group, alicePhone, [aliceLaptop, bobPhone]);

    // Bob acks the first thing he received, over the socket; Alice's phone
    // acks one over HTTP. The rest stay pending.
    const firstForBob = sent.find((s) => s.to === bobPhone.uuid && s.id)!;
    bobSocket.send(JSON.stringify({ v: 1, type: "ack", ids: [firstForBob.id] }));
    firstForBob.id = "acked";
    const firstForAlice = sent.find((s) => s.to === alicePhone.uuid && s.id)!;
    const ack = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${alicePhone.id}/acks`, ALICE, { ids: [firstForAlice.id] });
    expect(ack.status).toBe(200);
    firstForAlice.id = "acked";
  });

  afterAll(() => {
    for (const restore of restoreConsole) restore();
    h.close();
  });

  it("the logs carry no message bytes, and metric lines carry no id of anyone or anything (HD-4)", () => {
    const metrics = logged.filter((line) => line.includes('"msg":"metric"'));
    // The exchange produced sends, deliveries, socket opens and backlogs.
    const names = new Set(metrics.map((line) => (JSON.parse(line) as { metric: string }).metric));
    for (const name of ["send", "delivery", "socket", "backlog"]) expect(names).toContain(name);
    for (const line of logged) {
      expect(line).not.toContain(MARKER);
      expect(line).not.toContain(STATUS_MARKER);
      for (const s of sent) {
        expect(line).not.toContain(s.bytes.toString("base64"));
      }
    }
    for (const line of metrics) {
      expect(line).not.toMatch(/(usr|dev|org|cnv|env|sts|att)_[0-9a-z]{8,}/);
      expect(line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      for (const value of Object.values(JSON.parse(line) as Record<string, unknown>)) {
        expect(typeof value === "number" || /^[a-z_]+$/.test(String(value))).toBe(true);
      }
    }
  });

  it("the exchange happened: messages were stored, pushed and acked", () => {
    expect(sent.filter((s) => !s.ephemeral && s.id && s.id !== "acked").length).toBeGreaterThan(8);
    expect(sent.filter((s) => s.id === "acked")).toHaveLength(2);
    expect(sent.filter((s) => s.ephemeral)).toHaveLength(2);
    expect(h.mailboxes.all().size).toBe(4);
  });

  /** Every (table, column) in the database whose value contains bytes that were sent as a message. */
  function leaks(): { found: string[]; cells: number; tables: number } {
    const tables = (
      h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    ).map((t) => t.name);
    // The marker's own base64 depends on its alignment; the whole-ciphertext forms cover that.
    const needles = [
      MARKER,
      Buffer.from(MARKER).toString("hex"),
      ...sent.flatMap((s) => [s.bytes.toString("base64"), s.bytes.toString("hex")]),
    ];
    const found: string[] = [];
    let cells = 0;
    for (const table of tables) {
      for (const row of h.database.db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>) {
        for (const [column, value] of Object.entries(row)) {
          if (value === null) continue;
          cells += 1;
          if (forms(value).some((form) => needles.some((needle) => form.includes(needle)))) found.push(`${table}.${column}`);
        }
      }
    }
    return { found, cells, tables: tables.length };
  }

  it("the Status item's ciphertext is in exactly one cell, its own row's ciphertext, exactly as posted", () => {
    const needles = [STATUS_MARKER, Buffer.from(STATUS_MARKER).toString("hex"), status.bytes.toString("hex")];
    const exact = status.bytes.toString("base64");
    const tables = (
      h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    ).map((t) => t.name);
    const found: string[] = [];
    for (const table of tables) {
      for (const row of h.database.db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>) {
        for (const [column, value] of Object.entries(row)) {
          if (value === null) continue;
          if (forms(value).some((form) => form.includes(exact) || needles.some((needle) => form.includes(needle)))) {
            found.push(`${table}.${column}${value === exact ? " (exact)" : ""}`);
          }
        }
      }
    }
    expect(found).toEqual(["messaging_status_items.ciphertext (exact)"]);
    // And no Mailbox holds it: only its key travelled there, inside an envelope.
    for (const device of Object.values(devices)) {
      const everything = JSON.stringify(Object.values(h.mailbox(device).dump()).flatMap((t) => t.map((r) => Object.values(r).flatMap(forms))));
      expect(everything).not.toContain(STATUS_MARKER);
      expect(everything).not.toContain(exact);
    }
  });

  it("no table in the database holds any message bytes, in any encoding", () => {
    const result = leaks();
    expect(result.tables).toBeGreaterThan(20);
    expect(result.cells).toBeGreaterThan(100);
    expect(result.found).toEqual([]);
  });

  it("(the scan above would notice: a ciphertext written anywhere in the database is found)", () => {
    h.database.db.exec("CREATE TABLE scratch_leak (id INTEGER PRIMARY KEY, as_text TEXT, as_blob BLOB, as_hex TEXT)");
    const insert = h.database.db.prepare("INSERT INTO scratch_leak (as_text, as_blob, as_hex) VALUES (?, ?, ?)");
    try {
      insert.run(sent[0]!.bytes.toString("base64"), null, null);
      insert.run(null, sent[1]!.bytes, null);
      insert.run(null, null, `prefix ${sent[2]!.bytes.toString("hex")} suffix`);
      expect(leaks().found).toEqual(["scratch_leak.as_text", "scratch_leak.as_blob", "scratch_leak.as_hex"]);
    } finally {
      h.database.db.exec("DROP TABLE scratch_leak");
    }
    expect(leaks().found).toEqual([]);
  });

  it("the audit trail records the conversations and never a message", () => {
    const types = (
      h.database.db.prepare("SELECT DISTINCT type FROM events_event_log ORDER BY type").all() as Array<{ type: string }>
    ).map((r) => r.type);
    expect(types).toEqual(["conversation.created", "conversation.member_removed", "device.registered"]);
    // 9 stored sends, one ephemeral, a Status post and a Status view happened.
    // None left a row.
    expect(h.database.count("events_event_log")).toBe(4 + 2 + 1);
  });

  it("every cell of the messaging tables is an id, a kind, a number, a timestamp, or something registration uploaded", () => {
    const messagingTables = (
      h.database.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'messaging_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((t) => t.name);
    // If a table is added to the messaging context, this test must learn what may be in it.
    expect(messagingTables).toEqual([
      "messaging_attachment_backfill",
      "messaging_attachments",
      "messaging_blocks",
      "messaging_conversation_invites",
      "messaging_conversation_members",
      "messaging_conversation_mutes",
      "messaging_conversations",
      "messaging_device_links",
      "messaging_devices",
      "messaging_mesh_credentials",
      "messaging_native_push",
      "messaging_prekeys",
      "messaging_push_subscriptions",
      "messaging_reports",
      "messaging_status_items",
    ]);

    const users = new Set([ALICE, BOB, DAVE]);
    const deviceUuids = new Set(Object.values(devices).map((d) => d.uuid));
    const uploadedKeys = new Set<string>();
    const uploadedNames = new Set<string>();
    for (const request of registrations.values()) {
      uploadedNames.add(request.name);
      uploadedKeys.add(request.identityKey);
      for (const key of [request.signedPreKey, request.kyberLastResortPreKey, ...request.kyberOneTimePreKeys]) {
        uploadedKeys.add(key.publicKey);
        uploadedKeys.add(key.signature);
      }
      for (const key of request.oneTimePreKeys) uploadedKeys.add(key.publicKey);
    }

    const isTimestamp = (v: unknown) => typeof v === "string" && TIMESTAMP_RE.test(v);
    const isUuid = (v: unknown) => typeof v === "string" && UUID_RE.test(v);
    const isUser = (v: unknown) => typeof v === "string" && users.has(v);
    const isInt = (v: unknown) => typeof v === "number" && Number.isInteger(v);
    const oneOf = (...values: string[]) => (v: unknown) => typeof v === "string" && values.includes(v);
    const nullable = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
    const isSealedOrEmpty = (v: unknown) => typeof v === "string" && (v === "" || /^rs1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(v));

    const allowed: Record<string, Record<string, (v: unknown) => boolean>> = {
      // HD-9: that an attachment exists and whose it is; and a bucket-listing cursor.
      messaging_attachments: {
        org_id: (v) => v === ORG_A,
        id: (v) => typeof v === "string" && /^att_[0-9a-f]{32}$/.test(v),
        uploader_user_id: isUser,
        size: isInt,
        created_at: isTimestamp,
      },
      messaging_attachment_backfill: {
        bucket: (v) => v === "attachments",
        cursor: nullable((v) => typeof v === "string"),
        done_at: nullable(isTimestamp),
        updated_at: isTimestamp,
      },
      messaging_conversations: {
        id: isUuid,
        org_id: (v) => v === ORG_A,
        kind: oneOf("direct", "group"),
        created_by: isUser,
        created_at: isTimestamp,
      },
      messaging_conversation_members: {
        conversation_id: isUuid,
        user_id: isUser,
        role: oneOf("admin", "member"),
        joined_at: isTimestamp,
        left_at: nullable(isTimestamp),
      },
      messaging_devices: {
        id: isUuid,
        org_id: (v) => v === ORG_A,
        user_id: isUser,
        registration_id: isInt,
        identity_key: (v) => uploadedKeys.has(v as string),
        name: (v) => uploadedNames.has(v as string),
        last_seen_at: isTimestamp,
        revoked_at: nullable(isTimestamp),
        created_at: isTimestamp,
        device_number: isInt,
      },
      messaging_prekeys: {
        device_id: isUuid,
        kind: oneOf("signed", "kyber_last_resort", "one_time", "kyber_one_time"),
        key_id: isInt,
        public_key: (v) => uploadedKeys.has(v as string),
        signature: nullable((v) => uploadedKeys.has(v as string)),
        consumed_at: nullable(isTimestamp),
        created_at: isTimestamp,
      },
      // A Status item: ids, a size, two timestamps, and the ciphertext the
      // author posted, byte for byte. No key, no kind, no caption, no views.
      messaging_status_items: {
        id: isUuid,
        org_id: (v) => v === ORG_A,
        author_user_id: (v) => v === ALICE,
        author_device_id: (v) => deviceUuids.has(v as string),
        ciphertext: (v) => v === status.bytes.toString("base64"),
        size: (v) => v === status.bytes.length,
        created_at: isTimestamp,
        expires_at: isTimestamp,
      },
      // Device linking (UP4): short-lived rendezvous holding only public
      // ephemeral keys and AES-256-GCM wrapped identity ciphertext.
      messaging_device_links: {
        code: (v) => typeof v === "string" && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(v),
        org_id: (v) => v === ORG_A,
        user_id: isUser,
        ephemeral_public_key: (v) => typeof v === "string" && v.length > 0,
        device_name: (v) => typeof v === "string" && v.length > 0,
        status: oneOf("pending", "approved"),
        approver_ephemeral_public_key: nullable((v) => typeof v === "string" && v.length > 0),
        wrapped_identity: nullable((v) => typeof v === "string" && v.length > 0),
        created_at: isTimestamp,
        expires_at: isTimestamp,
        approved_at: nullable(isTimestamp),
      },
      // Reports (up-safety SF-2): THE EXCEPTION, and the only one. `note` and
      // `evidence` are what a reporter chose to send the owners from their own
      // device: the one place this server holds message content. Allowed here
      // and nowhere else, and only sealed (`rs1.<iv>.<ciphertext>`, AES-GCM
      // under messaging-worker's REPORTS_KEY) or empty; reports.test.ts checks
      // no readable word of it is in the table. Nothing the server relays
      // ever lands here: no row exists unless a member posts a report (this
      // test posts none).
      messaging_reports: {
        id: isUuid,
        org_id: (v) => v === ORG_A,
        reporter_user_id: isUser,
        reported_user_id: nullable(isUser),
        reported_bot_id: nullable((v) => typeof v === "string" && /^bot_[0-9a-f]{32}$/.test(v)),
        reported_bot_username: nullable((v) => typeof v === "string" && /^[A-Za-z0-9_]{3,40}$/.test(v)),
        reason: oneOf("spam", "harassment", "illegal", "other"),
        note: isSealedOrEmpty,
        evidence: isSealedOrEmpty,
        state: oneOf("open", "dismissed", "acted"),
        resolved_by: nullable(isUser),
        resolved_at: nullable(isTimestamp),
        created_at: isTimestamp,
      },
      // Blocked people (up-safety SF-1): two member ids and a time, nothing else.
      messaging_blocks: {
        org_id: (v) => v === ORG_A,
        blocker_user_id: isUser,
        blocked_user_id: isUser,
        created_at: isTimestamp,
      },
      // Group invite links (up-groups GR-3): ids, a random token and a time. No name: the link's fragment carries it.
      messaging_conversation_invites: {
        conversation_id: isUuid,
        org_id: (v) => v === ORG_A,
        token: (v) => typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v),
        created_by: isUser,
        created_at: isTimestamp,
      },
      // Muted conversations (up-flow FL-2): ids and an end time, nothing else.
      messaging_conversation_mutes: {
        conversation_id: isUuid,
        user_id: isUser,
        org_id: (v) => v === ORG_A,
        muted_until: nullable(isTimestamp),
        updated_at: isTimestamp,
      },
      // Mesh credentials (up-mesh MS-4): ids, a Noise static PUBLIC key, the
      // signing key's id and two times. The signed bytes are never stored.
      messaging_mesh_credentials: {
        device_id: isUuid,
        org_id: (v) => v === ORG_A,
        user_id: isUser,
        link_key: (v) => typeof v === "string" && Buffer.from(v, "base64").length === 32,
        // MS-10: the Ed25519 public key the device signs its mesh envelopes with.
        sign_key: (v) => v === null || (typeof v === "string" && Buffer.from(v, "base64").length === 32),
        key_id: (v) => typeof v === "string" && /^msk_[A-Za-z0-9_-]+$/.test(v),
        issued_at: isTimestamp,
        expires_at: isTimestamp,
      },
      // Native push (up-mesh MS-12): the platform's opaque push token, nothing else.
      messaging_native_push: {
        device_id: isUuid,
        org_id: (v) => v === ORG_A,
        user_id: isUser,
        platform: (v) => v === "apns" || v === "fcm",
        token: (v) => typeof v === "string" && /^[A-Za-z0-9:_\-.]+$/.test(v),
        updated_at: isTimestamp,
      },
      // Web Push subscriptions (UP5): endpoint + public push keys only.
      messaging_push_subscriptions: {
        device_id: isUuid,
        org_id: (v) => v === ORG_A,
        user_id: isUser,
        endpoint: (v) => typeof v === "string" && v.startsWith("https://"),
        p256dh: (v) => typeof v === "string" && v.length > 0,
        auth: (v) => typeof v === "string" && v.length > 0,
        created_at: isTimestamp,
        updated_at: isTimestamp,
      },
    };

    for (const table of messagingTables) {
      const rows = h.database.db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
      if (!["messaging_attachments", "messaging_attachment_backfill", "messaging_device_links", "messaging_push_subscriptions", "messaging_mesh_credentials", "messaging_native_push", "messaging_conversation_mutes", "messaging_blocks", "messaging_reports", "messaging_conversation_invites"].includes(table)) {
        expect(rows.length).toBeGreaterThan(0);
      }
      // A conversation alone puts nothing in the reports table.
      if (table === "messaging_reports") expect(rows).toEqual([]);
      for (const row of rows) {
        // No column this test does not know about.
        expect(Object.keys(row).sort()).toEqual(Object.keys(allowed[table]!).sort());
        for (const [column, value] of Object.entries(row)) {
          expect([table, column, value, allowed[table]![column]!(value)]).toEqual([table, column, value, true]);
        }
      }
    }
  });

  it("each Mailbox holds exactly the un-acked ciphertexts sent to its device, byte for byte, and nothing else", () => {
    const users = new Set([ALICE, BOB, DAVE]);
    const deviceIds = new Set(Object.values(devices).map((d) => d.id));
    const conversations = new Set([direct, group]);

    for (const device of Object.values(devices)) {
      const dump = h.mailbox(device).dump();
      expect(Object.keys(dump).sort()).toEqual(["call_pushes", "envelopes", "mailbox_state", "send_keys", "tickets"]);

      // up-calls CL-4: how often each caller's calls woke this device, for ten
      // minutes. A member's id and a time: not the call, and no content.
      for (const row of dump.call_pushes!) {
        expect(Object.keys(row).sort()).toEqual(["at", "sender_user_id"]);
        expect(users.has(row.sender_user_id as string)).toBe(true);
        expect(Number.isInteger(row.at)).toBe(true);
      }

      // UP-11: a send's key, remembered for a day so a repeat stores nothing.
      // The sending device, a random key, the envelope id and a time: no content.
      for (const row of dump.send_keys!) {
        expect(Object.keys(row).sort()).toEqual(["at", "envelope_id", "key"]);
        expect(String(row.key)).toMatch(/^[0-9a-f]{32}:[\x20-\x7e]{1,255}$/);
        expect(String(row.envelope_id)).toMatch(/^env_[0-9a-f]{32}$/);
        expect(Number.isInteger(row.at)).toBe(true);
      }

      const expected = sent.filter((s) => s.to === device.uuid && !s.ephemeral && s.id !== "acked");
      const rows = dump.envelopes!;
      expect(rows).toHaveLength(expected.length);

      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual([
          "ciphertext",
          "conversation_id",
          "id",
          "received_at",
          "sender_device_id",
          "sender_device_number",
          "sender_user_id",
          "size",
          "type",
        ]);
        const match = expected.find((s) => s.id === `env_${String(row.id)}`)!;
        expect(match).toBeDefined();
        // THE message content: exactly the bytes that were sent. Not one more, not one changed.
        expect(Buffer.from(row.ciphertext as Uint8Array).equals(match.bytes)).toBe(true);
        expect(row.type).toBe(match.type);
        // Its length, for the byte caps (HD-9): the server has always seen that.
        expect(row.size).toBe(match.bytes.byteLength);
        // Everything else is an id, a number or a timestamp.
        expect(String(row.id)).toMatch(/^[0-9a-f]{32}$/);
        expect(conversations.has(row.conversation_id as string)).toBe(true);
        expect(users.has(row.sender_user_id as string)).toBe(true);
        expect(deviceIds.has(row.sender_device_id as string)).toBe(true);
        expect([1, 2]).toContain(row.sender_device_number);
        expect(Number.isInteger(row.received_at)).toBe(true);
        expect(Math.abs(Date.now() - (row.received_at as number))).toBeLessThan(60_000);
      }

      // Ephemeral envelopes and acked ones are not there in any column of any table.
      const gone = sent.filter((s) => s.to === device.uuid && (s.ephemeral || s.id === "acked"));
      const everything = JSON.stringify(
        Object.values(dump).flatMap((table) => table.map((row) => Object.values(row).flatMap(forms))),
      );
      for (const entry of gone) {
        expect(everything).not.toContain(entry.bytes.toString("base64"));
        expect(everything).not.toContain(entry.bytes.toString("hex"));
      }

      for (const row of dump.tickets!) {
        expect(Object.keys(row).sort()).toEqual(["expires_at", "hash", "org_id", "user_id"]);
        expect(String(row.hash)).toMatch(/^[0-9a-f]{64}$/);
      }
      for (const row of dump.mailbox_state!) {
        expect(["last_envelope_id", "revoked_at"]).toContain(row.key);
        expect(String(row.value)).toMatch(/^[0-9a-f]{32}$|^\d+$/);
      }
    }
  });

  it("a Status item expires 24 hours after it was posted, and then the sweep leaves no trace of it", async () => {
    const row = h.database.db.prepare("SELECT created_at, expires_at FROM messaging_status_items").get() as {
      created_at: string;
      expires_at: string;
    };
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(24 * 3_600_000);

    // The cron, a second after expiry.
    expect(await sweepExpiredStatus(h.env, new Date(Date.parse(row.expires_at) + 1000))).toBe(1);
    const everything = (
      h.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    )
      .flatMap(({ name }) => h.database.db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>)
      .flatMap((r) => Object.values(r).flatMap((v) => (v === null ? [] : forms(v))))
      .join("\n");
    expect(everything).not.toContain(STATUS_MARKER);
    expect(everything).not.toContain(status.bytes.toString("base64"));
    expect(everything).not.toContain(status.bytes.toString("hex"));
    expect((await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/status/${status.id}`, BOB)).status).toBe(404);
  });

  it("once everything is acked, no message bytes remain anywhere at all", async () => {
    for (const device of Object.values(devices)) {
      const owner = device === devices.bobPhone ? BOB : device === devices.davePhone ? DAVE : ALICE;
      const ids = h.mailbox(device).dump().envelopes!.map((row) => `env_${String(row.id)}`);
      if (ids.length === 0) continue;
      // Dave was removed from the group, not from the workspace: his device still acks.
      const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${device.id}/acks`, owner, { ids });
      expect(res.status).toBe(200);
    }
    for (const device of Object.values(devices)) {
      const dump = h.mailbox(device).dump();
      expect(dump.envelopes).toEqual([]);
      const everything = Object.values(dump)
        .flatMap((table) => table.flatMap((row) => Object.values(row).flatMap(forms)))
        .join("\n");
      expect(everything).not.toContain(MARKER);
    }
  });
});
