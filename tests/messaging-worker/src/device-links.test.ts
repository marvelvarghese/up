import type { DeleteDeviceLinkResponse, DeviceLinkResponse } from "@saas/contracts/messaging";
import { DEVICE_LINK_LIMITS } from "@saas/contracts/messaging";
import { ALICE, BOB, ORG_A_PUBLIC, ORG_B_PUBLIC, createHarness, json, type Harness } from "./helpers";

interface Envelope<T> {
  data: T;
  meta: { requestId: string; cursor: string | null };
}

interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

const linksPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/devices/links`;

function p256Key(fill = 0x04): string {
  const bytes = new Uint8Array(DEVICE_LINK_LIMITS.ephemeralPublicKeyBytes);
  bytes[0] = 0x04;
  bytes.fill(fill, 1);
  return Buffer.from(bytes).toString("base64");
}

function wrappedCiphertext(len = 96): string {
  const bytes = new Uint8Array(len);
  bytes.fill(0xab);
  return Buffer.from(bytes).toString("base64");
}

describe("messaging-worker device links", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("creates, reads, approves, and deletes a device link end-to-end against SQLite", async () => {
    const reqKey = p256Key(0x11);
    const createRes = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: reqKey,
      deviceName: "Firefox on Linux",
    });
    expect(createRes.status).toBe(201);
    const created = await json<Envelope<DeviceLinkResponse>>(createRes);
    const code = created.data.link.code;
    expect(code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
    expect(created.data.link.status).toBe("pending");
    expect(created.data.link.deviceName).toBe("Firefox on Linux");
    expect(created.data.link.ephemeralPublicKey).toBe(reqKey);
    expect(created.data.link.approverEphemeralPublicKey).toBeNull();
    expect(created.data.link.wrappedIdentity).toBeNull();
    expect(h.database.count("messaging_device_links")).toBe(1);

    // Lookup works with lowercase and without dash
    const unformatted = code.replace("-", "").toLowerCase();
    const getRes = await h.call("GET", `${linksPath()}/${unformatted}`, ALICE);
    expect(getRes.status).toBe(200);
    const fetched = await json<Envelope<DeviceLinkResponse>>(getRes);
    expect(fetched.data.link.code).toBe(code);
    expect(fetched.data.link.status).toBe("pending");

    // Approver posts wrapped identity
    const approverKey = p256Key(0x22);
    const wrapped = wrappedCiphertext(112);
    const approveRes = await h.call("POST", `${linksPath()}/${code}/approve`, ALICE, {
      approverEphemeralPublicKey: approverKey,
      wrappedIdentity: wrapped,
    });
    expect(approveRes.status).toBe(200);
    const approved = await json<Envelope<DeviceLinkResponse>>(approveRes);
    expect(approved.data.link.status).toBe("approved");
    expect(approved.data.link.approverEphemeralPublicKey).toBe(approverKey);
    expect(approved.data.link.wrappedIdentity).toBe(wrapped);
    expect(approved.data.link.approvedAt).not.toBeNull();

    // Second approve on an already-approved link returns 404
    const secondApprove = await h.call("POST", `${linksPath()}/${code}/approve`, ALICE, {
      approverEphemeralPublicKey: p256Key(0x33),
      wrappedIdentity: wrappedCiphertext(112),
    });
    expect(secondApprove.status).toBe(404);

    // Poll returns approved state
    const pollRes = await h.call("GET", `${linksPath()}/${code}`, ALICE);
    expect(pollRes.status).toBe(200);
    const polled = await json<Envelope<DeviceLinkResponse>>(pollRes);
    expect(polled.data.link.status).toBe("approved");
    expect(polled.data.link.wrappedIdentity).toBe(wrapped);

    // Delete removes the link and returns deleted: true
    const delRes = await h.call("DELETE", `${linksPath()}/${code}`, ALICE);
    expect(delRes.status).toBe(200);
    const deleted = await json<Envelope<DeleteDeviceLinkResponse>>(delRes);
    expect(deleted.data.deleted).toBe(true);
    expect(h.database.count("messaging_device_links")).toBe(0);

    // Deleting again returns deleted: false
    const delAgain = await h.call("DELETE", `${linksPath()}/${code}`, ALICE);
    expect(delAgain.status).toBe(200);
    expect((await json<Envelope<DeleteDeviceLinkResponse>>(delAgain)).data.deleted).toBe(false);
  });

  it("isolates device links by user and organization", async () => {
    const createRes = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: p256Key(0x44),
      deviceName: "Safari on iPad",
    });
    expect(createRes.status).toBe(201);
    const code = (await json<Envelope<DeviceLinkResponse>>(createRes)).data.link.code;

    // Bob in the same org cannot read, approve, or delete Alice's link
    const bobGet = await h.call("GET", `${linksPath()}/${code}`, BOB);
    expect(bobGet.status).toBe(404);

    const bobApprove = await h.call("POST", `${linksPath()}/${code}/approve`, BOB, {
      approverEphemeralPublicKey: p256Key(0x55),
      wrappedIdentity: wrappedCiphertext(),
    });
    expect(bobApprove.status).toBe(404);

    const bobDelete = await h.call("DELETE", `${linksPath()}/${code}`, BOB);
    expect(bobDelete.status).toBe(200);
    expect((await json<Envelope<DeleteDeviceLinkResponse>>(bobDelete)).data.deleted).toBe(false);
    expect(h.database.count("messaging_device_links")).toBe(1);

    // Cross-org access does not find a link created in another org
    const otherOrgGet = await h.call("GET", `${linksPath(ORG_B_PUBLIC)}/${code}`, ALICE);
    expect(otherOrgGet.status).toBe(404);
  });

  it("treats expired links as not found and prunes them on next create", async () => {
    const createRes = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: p256Key(0x66),
      deviceName: "Old Browser",
    });
    expect(createRes.status).toBe(201);
    const expiredCode = (await json<Envelope<DeviceLinkResponse>>(createRes)).data.link.code;

    // Force the row to be expired
    h.database.db
      .prepare("UPDATE messaging_device_links SET expires_at = ? WHERE code = ?")
      .run(new Date(Date.now() - 60_000).toISOString(), expiredCode);

    const getRes = await h.call("GET", `${linksPath()}/${expiredCode}`, ALICE);
    expect(getRes.status).toBe(404);

    const approveRes = await h.call("POST", `${linksPath()}/${expiredCode}/approve`, ALICE, {
      approverEphemeralPublicKey: p256Key(0x77),
      wrappedIdentity: wrappedCiphertext(),
    });
    expect(approveRes.status).toBe(404);

    // Creating a new link prunes the expired one for the same user/org
    const nextRes = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: p256Key(0x88),
      deviceName: "New Browser",
    });
    expect(nextRes.status).toBe(201);
    expect(h.database.count("messaging_device_links")).toBe(1);
  });

  it("validates public key and ciphertext sizes", async () => {
    const badCreate = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: Buffer.from("too-short").toString("base64"),
      deviceName: "",
    });
    expect(badCreate.status).toBe(422);
    const err = await json<ErrorBody>(badCreate);
    expect(err.error.code).toBe("validation_failed");

    const createRes = await h.call("POST", linksPath(), ALICE, {
      ephemeralPublicKey: p256Key(0x99),
      deviceName: "Valid Browser",
    });
    const code = (await json<Envelope<DeviceLinkResponse>>(createRes)).data.link.code;

    const badApprove = await h.call("POST", `${linksPath()}/${code}/approve`, ALICE, {
      approverEphemeralPublicKey: p256Key(0xaa),
      wrappedIdentity: Buffer.from("tiny").toString("base64"),
    });
    expect(badApprove.status).toBe(422);
  });
});
