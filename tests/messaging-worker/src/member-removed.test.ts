import { randomBytes } from "node:crypto";
import type { OfflinePackResponse } from "@saas/contracts/messaging";
import { sweepRemovedMembers } from "../../../apps/messaging-worker/src/scheduled";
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
  json,
  openDirect,
  registerDevice,
  type Harness,
  type RegisteredDevice,
} from "./helpers";

// up-hardening HD-8: when someone is removed from a workspace or leaves it,
// their messaging there ends. membership-worker says so on an internal route;
// a scheduled sweep does the same for anyone that call did not reach. Over a
// real SQLite database with every migration applied, and the real Mailbox.

const DAVE = `usr_${"da7e".padStart(32, "0")}`;
const removedPath = (user: string, org = ORG_A_PUBLIC) => `/v1/internal/organizations/${org}/members/${user}/removed`;
const INTERNAL = { "x-internal-caller": "membership-worker" };

interface Removed {
  data: { removed: { devicesRevoked: number; mailboxes: number; conversationsLeft: number; promoted: number; statusItems: number } };
}

describe("HD-8: removal from a workspace ends that person's messaging there", () => {
  let h: Harness;
  let phone: RegisteredDevice;
  let laptop: RegisteredDevice;
  let bobPhone: RegisteredDevice;
  let direct: string;

  /** membership-worker's call, after the removal has committed (the directory is the membership). */
  const remove = async (user: string, org = ORG_A_PUBLIC, orgUuid = ORG_A) => {
    h.directory.remove(orgUuid, user);
    return h.call("POST", removedPath(user, org), null, undefined, "user", INTERNAL);
  };

  const role = (conversation: string, user: string): string | null => {
    const uuid = conversation.replace(/^cnv_/, "");
    const rows = h.database.db
      .prepare("SELECT m.role AS role FROM messaging_conversation_members m WHERE m.user_id = ? AND m.left_at IS NULL AND replace(m.conversation_id, '-', '') = ?")
      .all(user, uuid) as { role: string }[];
    return rows[0]?.role ?? null;
  };

  beforeEach(async () => {
    h = createHarness();
    h.directory.add(ORG_A, DAVE, "builder").add(ORG_B, ALICE, "builder");
    phone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    laptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1 });
    bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2 });
    direct = await openDirect(h, ALICE, BOB);
    for (const text of ["one", "two"]) {
      const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${direct}/messages`, BOB, {
        senderDeviceId: bobPhone.id,
        envelopes: [phone, laptop].map((d) => ({ deviceId: d.id, type: 1, ciphertext: ciphertext(text) })),
      });
      expect(res.status).toBe(201);
    }
    const status = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/status`, ALICE, {
      authorDeviceId: phone.id,
      ciphertext: randomBytes(100).toString("base64"),
    });
    expect(status.status).toBe(201);
  });
  afterEach(() => h.close());

  it("revokes their devices, drops their keys and registrations, empties their mailboxes and closes an open socket", async () => {
    await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/devices/${phone.id}/native-push`, ALICE, { platform: "apns", token: "ab".repeat(32) });
    const socket = await connect(h, ALICE, phone);
    expect(h.mailbox(laptop).count("envelopes")).toBe(2);
    expect(h.database.count("messaging_prekeys", `device_id = '${phone.uuid}'`)).toBeGreaterThan(0);

    const res = await remove(ALICE);
    expect(res.status).toBe(200);
    expect((await json<Removed>(res)).data.removed).toMatchObject({ devicesRevoked: 2, mailboxes: 2, statusItems: 1 });

    expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND org_id = '${ORG_A}' AND revoked_at IS NULL`)).toBe(0);
    expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND org_id = '${ORG_A}' AND revoked_at IS NOT NULL`)).toBe(2);
    expect(h.database.count("messaging_prekeys", `device_id IN ('${phone.uuid}', '${laptop.uuid}')`)).toBe(0);
    expect(h.database.count("messaging_native_push", `user_id = '${ALICE}'`)).toBe(0);
    expect(h.database.count("messaging_status_items", `author_user_id = '${ALICE}'`)).toBe(0);
    for (const device of [phone, laptop]) expect(h.mailbox(device).count("envelopes")).toBe(0);
    expect(socket.closedByPeer).not.toBeNull();

    // Bob keeps everything of his.
    expect(h.database.count("messaging_devices", `user_id = '${BOB}' AND revoked_at IS NULL`)).toBe(1);
    expect(h.database.count("messaging_prekeys", `device_id = '${bobPhone.uuid}'`)).toBeGreaterThan(0);
  });

  it("nothing can be sent to their devices afterwards, and a new socket is refused", async () => {
    await remove(ALICE);
    const send = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${direct}/messages`, BOB, {
      senderDeviceId: bobPhone.id,
      envelopes: [{ deviceId: phone.id, type: 1, ciphertext: ciphertext("late") }],
    });
    expect(send.status).toBeGreaterThanOrEqual(400);
    expect(h.mailbox(phone).count("envelopes")).toBe(0);
    // Even put back in the workspace, the old device stays revoked.
    h.directory.add(ORG_A, ALICE, "builder");
    const ticket = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${phone.id}/socket-tickets`, ALICE);
    expect(ticket.status).toBe(404);
  });

  it("their devices are on the signed mesh revocation list of the next offline pack, and not among its devices", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    h.env.MESH_SIGNING_KEY = Buffer.from(new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer)).toString("base64");
    const joined = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/devices/${phone.id}/mesh-credential`, ALICE, {
      linkKey: randomBytes(32).toString("base64"),
    });
    expect(joined.status).toBeLessThan(300);
    expect(h.database.count("messaging_mesh_credentials", `user_id = '${ALICE}'`)).toBe(1);
    await remove(ALICE);
    const pack = (await json<{ data: OfflinePackResponse }>(await h.call("GET", `/v1/organizations/${ORG_A_PUBLIC}/mesh/offline-pack`, BOB))).data;
    expect(pack.devices.map((d) => d.deviceId)).toEqual([bobPhone.id]);
    expect([...pack.revocations.claims.devices].sort()).toEqual([phone.id, laptop.id].sort());
    expect(h.database.count("messaging_mesh_credentials", `user_id = '${ALICE}'`)).toBe(0);
  });

  it("they have left every conversation of the workspace; the others stay in theirs", async () => {
    const group = await createGroup(h, BOB, [ALICE, DAVE]);
    const res = await remove(ALICE);
    expect((await json<Removed>(res)).data.removed.conversationsLeft).toBe(2);
    expect(role(direct, ALICE)).toBeNull();
    expect(role(group, ALICE)).toBeNull();
    expect(role(group, BOB)).toBe("admin");
    expect(role(group, DAVE)).toBe("member");
    expect(role(direct, BOB)).toBe("member");
  });

  it("a group they were the only admin of gets its longest-standing member as admin, who can then manage it", async () => {
    const group = await createGroup(h, ALICE, [BOB, DAVE]);
    expect(role(group, ALICE)).toBe("admin");
    expect(role(group, BOB)).toBe("member");

    const res = await remove(ALICE);
    expect((await json<Removed>(res)).data.removed.promoted).toBe(1);
    const admins = [BOB, DAVE].filter((u) => role(group, u) === "admin");
    expect(admins).toHaveLength(1);

    // The new admin can remove the other member: the group can be managed again.
    const [admin, other] = admins[0] === BOB ? [BOB, DAVE] : [DAVE, BOB];
    const managed = await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${group}/members`, admin, { add: [], remove: [other] });
    expect(managed.status).toBe(200);
  });

  it("a group that still has another admin promotes nobody", async () => {
    const group = await createGroup(h, BOB, [ALICE, DAVE]);
    const res = await remove(ALICE);
    expect((await json<Removed>(res)).data.removed.promoted).toBe(0);
    expect(role(group, DAVE)).toBe("member");
  });

  it("their other workspaces are not touched", async () => {
    const elsewhere = await registerDevice(h, ALICE, ORG_B_PUBLIC, { identity: 1 });
    const other = await openDirect(h, ALICE, CAROL, ORG_B_PUBLIC);
    await remove(ALICE);
    expect(h.database.count("messaging_devices", `id = '${elsewhere.uuid}' AND revoked_at IS NULL`)).toBe(1);
    expect(h.database.count("messaging_prekeys", `device_id = '${elsewhere.uuid}'`)).toBeGreaterThan(0);
    expect(role(other, ALICE)).toBe("member");
  });

  it("is idempotent", async () => {
    expect((await remove(ALICE)).status).toBe(200);
    const again = await remove(ALICE);
    expect(again.status).toBe(200);
    expect((await json<Removed>(again)).data.removed).toMatchObject({ devicesRevoked: 0, conversationsLeft: 0, promoted: 0, statusItems: 0, mailboxes: 2 });
  });

  it("answers 503 when a mailbox cannot be reached, with the rows already done, and a repeat finishes it", async () => {
    const real = h.env.MAILBOX!;
    h.env.MAILBOX = {
      idFromName: (name: string) => real.idFromName(name),
      get: () => ({ fetch: () => Promise.reject(new Error("unreachable")) }),
    } as unknown as DurableObjectNamespace;
    const failed = await remove(ALICE);
    expect(failed.status).toBe(503);
    expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND org_id = '${ORG_A}' AND revoked_at IS NULL`)).toBe(0);
    expect(h.mailbox(phone).count("envelopes")).toBe(2);

    h.env.MAILBOX = real;
    expect((await remove(ALICE)).status).toBe(200);
    expect(h.mailbox(phone).count("envelopes")).toBe(0);
  });

  describe("who may call the route", () => {
    it.each([
      ["no internal caller", {}],
      ["an unknown internal caller", { "x-internal-caller": "someone-else" }],
    ])("%s is answered 404 and nothing changes", async (_name, headers) => {
      const res = await h.call("POST", removedPath(ALICE), null, undefined, "user", headers);
      expect(res.status).toBe(404);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND revoked_at IS NULL`)).toBe(2);
    });

    it("a signed-in member (the way api-edge forwards a browser's request) is answered 404", async () => {
      for (const who of [ALICE, BOB]) {
        const res = await h.call("POST", removedPath(ALICE), who, undefined, "user", INTERNAL);
        expect(res.status).toBe(404);
      }
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND revoked_at IS NULL`)).toBe(2);
    });

    it("only POST", async () => {
      expect((await h.call("GET", removedPath(ALICE), null, undefined, "user", INTERNAL)).status).toBe(405);
      expect((await h.call("DELETE", removedPath(ALICE), null, undefined, "user", INTERNAL)).status).toBe(405);
    });

    it("an id that is not one is refused like any unknown resource", async () => {
      const res = await h.call("POST", "/v1/internal/organizations/nope/members/x/removed", null, undefined, "user", INTERNAL);
      expect(res.status).toBe(401);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND revoked_at IS NULL`)).toBe(2);
    });
  });

  describe("the scheduled sweep, for a removal messaging was never told about", () => {
    // The harness keeps membership-worker's role assignments in the database
    // in step with the directory: removing someone revokes theirs.

    it("ends the messaging of someone who holds no role in the workspace any more, and leaves members alone", async () => {
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const davePhone = await registerDevice(h, DAVE, ORG_A_PUBLIC, { identity: 3 });
      h.directory.remove(ORG_A, ALICE).remove(ORG_A, DAVE);

      expect(await sweepRemovedMembers(h.env)).toBe(2);

      expect(h.database.count("messaging_devices", `user_id IN ('${ALICE}', '${DAVE}') AND revoked_at IS NULL`)).toBe(0);
      expect(h.mailbox(phone).count("envelopes")).toBe(0);
      expect(h.mailbox(davePhone).count("envelopes")).toBe(0);
      expect(role(group, ALICE)).toBeNull();
      expect(role(group, DAVE)).toBeNull();
      expect(role(group, BOB)).toBe("admin");
      expect(h.database.count("messaging_devices", `user_id = '${BOB}' AND revoked_at IS NULL`)).toBe(1);

      // Nothing left to find.
      expect(await sweepRemovedMembers(h.env)).toBe(0);
    });

    it("finds nobody while everyone with a device or a conversation holds a role", async () => {
      await createGroup(h, ALICE, [BOB, DAVE]);
      expect(await sweepRemovedMembers(h.env)).toBe(0);
      expect(h.database.count("messaging_devices", "revoked_at IS NULL")).toBe(3);
      expect(h.database.count("messaging_status_items")).toBe(1);
    });

    it("someone removed and added back holds a role again and is left alone", async () => {
      h.directory.remove(ORG_A, ALICE).add(ORG_A, ALICE, "viewer");
      expect(await sweepRemovedMembers(h.env)).toBe(0);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND revoked_at IS NULL`)).toBe(2);
    });

    it("someone still a member of another workspace keeps their messaging there", async () => {
      const elsewhere = await registerDevice(h, ALICE, ORG_B_PUBLIC, { identity: 1 });
      h.directory.remove(ORG_A, ALICE);
      expect(await sweepRemovedMembers(h.env)).toBe(1);
      expect(h.database.count("messaging_devices", `id = '${elsewhere.uuid}' AND revoked_at IS NULL`)).toBe(1);
      expect(h.database.count("messaging_devices", `user_id = '${ALICE}' AND org_id = '${ORG_A}' AND revoked_at IS NULL`)).toBe(0);
    });
  });

  describe("deleting an account (LN-4)", () => {
    it("hands a group to its longest-standing member when the only admin's account goes", async () => {
      const group = await createGroup(h, ALICE, [BOB, DAVE]);
      const res = await h.call("DELETE", "/v1/me/messaging-data", ALICE);
      expect(res.status).toBe(200);
      expect((await json<{ data: { deleted: { promoted: number } } }>(res)).data.deleted.promoted).toBe(1);
      expect([BOB, DAVE].filter((u) => role(group, u) === "admin")).toHaveLength(1);
    });

    it("promotes nobody where another admin remains, or in a direct chat", async () => {
      const group = await createGroup(h, BOB, [ALICE, DAVE]);
      const res = await h.call("DELETE", "/v1/me/messaging-data", ALICE);
      expect((await json<{ data: { deleted: { promoted: number } } }>(res)).data.deleted.promoted).toBe(0);
      expect(role(group, DAVE)).toBe("member");
      expect(role(direct, BOB)).toBe("member");
    });
  });
});
