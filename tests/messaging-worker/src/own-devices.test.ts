// up-flow FL-1: a send marked `ownDevicesOnly` is a note from one of a
// member's devices to their other devices (a chat deleted, pinned, archived
// or marked unread). It names exactly those devices, reaches nobody else and
// wakes no one with a push.
import type { DeviceListMismatchDetails, SendMessageResponse } from "@saas/contracts/messaging";
import {
  ALICE,
  BOB,
  CAROL,
  ORG_A,
  ORG_A_PUBLIC,
  createGroup,
  createHarness,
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

const subPath = (deviceId: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${deviceId}/push-subscription`;

async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKey: Buffer.from(raw).toString("base64url"), privateKey: jwk.d! };
}

describe("POST /conversations/{cnv}/messages with ownDevicesOnly (FL-1)", () => {
  let h: Harness;
  let alicePhone: RegisteredDevice;
  let aliceLaptop: RegisteredDevice;
  let bobPhone: RegisteredDevice;
  let direct: string;

  beforeEach(async () => {
    h = createHarness();
    alicePhone = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice phone" });
    aliceLaptop = await registerDevice(h, ALICE, ORG_A_PUBLIC, { identity: 1, name: "Alice laptop" });
    bobPhone = await registerDevice(h, BOB, ORG_A_PUBLIC, { identity: 2, name: "Bob phone" });
    direct = await openDirect(h, ALICE, BOB);
  });

  afterEach(() => {
    h.close();
  });

  it("stores the envelope for the member's other devices and gives the other member nothing", async () => {
    const res = await send(h, ALICE, direct, alicePhone, [{ to: aliceLaptop, text: "note to self", type: 2 }], { ownDevicesOnly: true });
    expect(res.status).toBe(201);
    const { data } = await json<Envelope<SendMessageResponse>>(res);
    expect(data.envelopes.map((e) => e.deviceId)).toEqual([aliceLaptop.id]);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(1);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(0);
    expect(h.mailbox(alicePhone).count("envelopes")).toBe(0);
  });

  it("refuses an envelope for anyone else's device, and answers the member's own devices to encrypt to", async () => {
    const res = await send(
      h,
      ALICE,
      direct,
      alicePhone,
      [
        { to: aliceLaptop, text: "note", type: 2 },
        { to: bobPhone, text: "not yours", type: 2 },
      ],
      { ownDevicesOnly: true },
    );
    expect(res.status).toBe(409);
    const body = await json<ErrorBody<DeviceListMismatchDetails>>(res);
    expect(body.error.code).toBe("device_list_mismatch");
    expect(body.error.details.devices.map((d) => d.deviceId)).toEqual([aliceLaptop.id]);
    expect(body.error.details.extra).toEqual([bobPhone.id]);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(0);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(0);
  });

  it("refuses a send that leaves one of the member's devices out", async () => {
    const res = await send(h, ALICE, direct, alicePhone, [], { ownDevicesOnly: true });
    expect(res.status).toBe(409);
    const body = await json<ErrorBody<DeviceListMismatchDetails>>(res);
    expect(body.error.details.missing).toEqual([aliceLaptop.id]);
  });

  it("is an empty, accepted send for a member with one device", async () => {
    const res = await send(h, BOB, direct, bobPhone, [], { ownDevicesOnly: true });
    expect(res.status).toBe(201);
    expect(h.mailbox(alicePhone).count("envelopes")).toBe(0);
    expect(h.mailbox(aliceLaptop).count("envelopes")).toBe(0);
  });

  it("works in a group the same way, and is refused for someone who is not in the conversation", async () => {
    h.directory.add(ORG_A, CAROL);
    const carolPhone = await registerDevice(h, CAROL, ORG_A_PUBLIC, { identity: 3, name: "Carol phone" });
    const group = await createGroup(h, ALICE, [BOB]);
    const ok = await send(h, ALICE, group, alicePhone, [{ to: aliceLaptop, text: "note", type: 2 }], { ownDevicesOnly: true });
    expect(ok.status).toBe(201);
    expect(h.mailbox(bobPhone).count("envelopes")).toBe(0);
    const outsider = await send(h, CAROL, group, carolPhone, [], { ownDevicesOnly: true });
    expect(outsider.status).toBe(404);
  });

  it("cannot be combined with ephemeral, and must be a boolean", async () => {
    const both = await send(h, ALICE, direct, alicePhone, [{ to: aliceLaptop, text: "x", type: 2 }], { ownDevicesOnly: true, ephemeral: true });
    expect(both.status).toBe(422);
    const wrong = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${direct}/messages`, ALICE, {
      senderDeviceId: alicePhone.id,
      envelopes: [],
      ownDevicesOnly: "yes",
    });
    expect(wrong.status).toBe(422);
  });

  it("sends no push, where an ordinary message to the same offline device sends one", async () => {
    const vapid = await vapidKeys();
    h.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    h.env.VAPID_PRIVATE_KEY = vapid.privateKey;
    let pushes = 0;
    h.env.PUSH_FETCH = (async () => {
      pushes += 1;
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const put = await h.call("PUT", subPath(aliceLaptop.id), ALICE, {
      endpoint: "https://fcm.googleapis.com/fcm/send/example-token-12345",
      keys: {
        p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
        auth: "tBHItJI5svbpez7KI4CCXg",
      },
    });
    expect(put.status).toBeLessThan(300);

    const note = await send(h, ALICE, direct, alicePhone, [{ to: aliceLaptop, text: "note", type: 2 }], { ownDevicesOnly: true });
    expect(note.status).toBe(201);
    expect(pushes).toBe(0);

    const message = await send(h, ALICE, direct, alicePhone, [
      { to: aliceLaptop, text: "copy", type: 2 },
      { to: bobPhone, text: "hello", type: 2 },
    ]);
    expect(message.status).toBe(201);
    expect(pushes).toBe(1);
  });
});
