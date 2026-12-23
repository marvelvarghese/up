import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync } from "node:crypto";
import type { ConversationResponse } from "@saas/contracts/messaging";
import { CALL_PUSH_LIMITS } from "@saas/contracts/messaging";
import { resetNativePushCaches } from "../../../apps/messaging-worker/src/native-push";
import { ALICE, BOB, ORG_A_PUBLIC, connect, createHarness, json, registerDevice, settle, type Harness, type RegisteredDevice } from "./helpers";

// up-calls CL-4: a send that starts a call rings the devices of the person
// called that have no socket open, with a call push through whichever push
// service the device uses. The push says only that a call is ringing. With
// no push keys set, nothing is sent: the feature is inert.

interface Envelope<T> {
  data: T;
}
interface Call {
  url: string;
  headers: Headers;
  body: Uint8Array;
  text: string;
}

const nativePath = (dev: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${dev}/native-push`;
const webPath = (dev: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${dev}/push-subscription`;
const APNS_TOKEN = "a".repeat(64);
const VOIP_TOKEN = "b".repeat(64);
const FCM_TOKEN = "fcm-token:APA91bExample_token-123";
const WEB_ENDPOINT = "https://fcm.googleapis.com/fcm/send/example-web-token";

function recorder() {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    const raw = init?.body;
    const body = raw instanceof Uint8Array ? raw : new TextEncoder().encode(String(raw ?? ""));
    calls.push({ url, headers: new Headers(init?.headers), body, text: Buffer.from(body).toString("latin1") });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

function withApns(h: Harness): void {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  h.env.APNS_KEY_P8 = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  h.env.APNS_KEY_ID = "ABC123DEFG";
  h.env.APNS_TEAM_ID = "TEAM123456";
  h.env.APNS_TOPIC = "com.sourceplane.up";
}

function withFcm(h: Harness): void {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  h.env.FCM_SERVICE_ACCOUNT = JSON.stringify({
    project_id: "up-test",
    client_email: "push@up-test.iam.gserviceaccount.com",
    private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

async function withVapid(h: Harness): Promise<void> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  h.env.VAPID_PUBLIC_KEY = Buffer.from((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer).toString("base64url");
  h.env.VAPID_PRIVATE_KEY = ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!;
}

async function direct(h: Harness): Promise<string> {
  const conv = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations`, ALICE, { kind: "direct", userId: BOB });
  return (await json<Envelope<ConversationResponse>>(conv)).data.conversation.id;
}

/** Alice sends to every other device in her chat with Bob. `extra`: fields on the request beside the envelopes. */
function send(h: Harness, conversationId: string, from: RegisteredDevice, to: RegisteredDevice[], extra: Record<string, unknown> = {}): Promise<Response> {
  return h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${conversationId}/messages`, ALICE, {
    senderDeviceId: from.id,
    envelopes: to.map((device) => ({ deviceId: device.id, type: 3, ciphertext: Buffer.from("an-encrypted-offer").toString("base64") })),
    ...extra,
  });
}

describe("up-calls CL-4: the call push", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetNativePushCaches();
  });
  afterEach(() => h.close());

  it("is inert without push keys: a call's send is a send, and nothing leaves the server", async () => {
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN, voipToken: VOIP_TOKEN });
    const res = await send(h, await direct(h), alice, [bob], { call: true });
    expect(res.status).toBe(201);
    await settle();
    expect(calls).toEqual([]);
    // The offer is in Bob's mailbox like any envelope.
    expect(h.mailbox(bob).count("envelopes")).toBe(1);
  });

  it("rings an iPhone through PushKit: the VoIP token, the .voip topic, an expiry with the ring, and a payload that names nobody", async () => {
    withApns(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    expect((await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN, voipToken: VOIP_TOKEN })).status).toBe(200);
    const conversationId = await direct(h);
    const before = Math.floor(Date.now() / 1000);
    expect((await send(h, conversationId, alice, [bob], { call: true })).status).toBe(201);
    await settle();

    expect(calls).toHaveLength(1);
    const push = calls[0]!;
    expect(push.url).toBe(`https://api.push.apple.com/3/device/${VOIP_TOKEN}`);
    expect(push.headers.get("apns-push-type")).toBe("voip");
    expect(push.headers.get("apns-topic")).toBe("com.sourceplane.up.voip");
    expect(push.headers.get("apns-priority")).toBe("10");
    const expires = Number(push.headers.get("apns-expiration"));
    expect(expires).toBeGreaterThanOrEqual(before + CALL_PUSH_LIMITS.ttlSeconds);
    expect(expires).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + CALL_PUSH_LIMITS.ttlSeconds);
    expect(JSON.parse(push.text)).toEqual({ up: "call" });
    for (const secret of [ALICE, BOB, conversationId, alice.id, bob.id, "an-encrypted-offer", "usr_", "cnv_", "dev_"]) expect(push.text).not.toContain(secret);

    // An ordinary message to the same phone is still the ordinary notification, to the ordinary token.
    expect((await send(h, conversationId, alice, [bob])).status).toBe(201);
    await settle();
    expect(calls[1]!.url).toBe(`https://api.push.apple.com/3/device/${APNS_TOKEN}`);
    expect(calls[1]!.headers.get("apns-push-type")).toBe("alert");
  });

  it("an iPhone that has sent no call token gets the ordinary push for a call; only APNs may send one", async () => {
    withApns(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    for (const bad of [
      { platform: "fcm", token: FCM_TOKEN, voipToken: VOIP_TOKEN },
      { platform: "apns", token: APNS_TOKEN, voipToken: "has spaces" },
      { platform: "apns", token: APNS_TOKEN, voipToken: "" },
      { platform: "apns", token: APNS_TOKEN, voipToken: 7 },
    ]) {
      expect((await h.call("PUT", nativePath(bob.id), BOB, bad)).status).toBe(422);
    }
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN });
    await send(h, await direct(h), alice, [bob], { call: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.push.apple.com/3/device/${APNS_TOKEN}`);
    expect(calls[0]!.headers.get("apns-push-type")).toBe("alert");
    // Sending the token again without a call token clears one sent before.
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN, voipToken: VOIP_TOKEN });
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN });
    const row = h.database.db.prepare("SELECT voip_token FROM messaging_native_push").get() as { voip_token: string | null };
    expect(row.voip_token).toBeNull();
  });

  it("works while the database is still as it was before migration 400: tokens are saved and read without the call-token column", async () => {
    // A Worker can be live for some minutes before the migration has run.
    h.database.db.exec("ALTER TABLE messaging_native_push DROP COLUMN voip_token");
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    // An iPhone's call token cannot be kept yet; its registration still succeeds, with the token for messages.
    expect((await h.call("PUT", nativePath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN, voipToken: VOIP_TOKEN })).status).toBe(200);
    // The same device registered again, as an Android phone: the row is replaced, and read back for the call.
    expect((await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN })).status).toBe(200);
    await send(h, await direct(h), alice, [bob], { call: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.text).message.data).toEqual({ up: "call" });
  });

  it("rings an Android phone with a data message and no notification part, dropped if it cannot be delivered while the call rings", async () => {
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN });
    const conversationId = await direct(h);
    await send(h, conversationId, alice, [bob], { call: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.text)).toEqual({
      message: { token: FCM_TOKEN, data: { up: "call" }, android: { priority: "HIGH", ttl: `${CALL_PUSH_LIMITS.ttlSeconds}s` } },
    });
    for (const secret of [ALICE, conversationId, "notification", "an-encrypted-offer"]) expect(calls[0]!.text).not.toContain(secret);
  });

  it("rings a browser with the one Web Push that has a body: sealed to the browser's keys, saying only that a call is ringing", async () => {
    await withVapid(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    const browser = createECDH("prime256v1");
    browser.generateKeys();
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const put = await h.call("PUT", webPath(bob.id), BOB, {
      endpoint: WEB_ENDPOINT,
      keys: { p256dh: browser.getPublicKey().toString("base64url"), auth: Buffer.from(auth).toString("base64url") },
    });
    expect(put.status).toBe(200);
    const conversationId = await direct(h);
    await send(h, conversationId, alice, [bob], { call: true });
    await settle();

    expect(calls).toHaveLength(1);
    const push = calls[0]!;
    expect(push.url).toBe(WEB_ENDPOINT);
    expect(push.headers.get("content-encoding")).toBe("aes128gcm");
    expect(push.headers.get("ttl")).toBe(String(CALL_PUSH_LIMITS.ttlSeconds));
    expect(push.headers.get("urgency")).toBe("high");
    expect(push.headers.get("topic")).toBe("up-call");
    expect(push.headers.get("authorization")).toMatch(/^vapid t=/);
    // The push service cannot read it; the browser can.
    for (const secret of ["call", ALICE, conversationId]) expect(push.text).not.toContain(secret);
    const salt = push.body.subarray(0, 16);
    const asPublic = push.body.subarray(21, 21 + push.body[20]!);
    const sealed = push.body.subarray(21 + push.body[20]!);
    const shared = browser.computeSecret(Buffer.from(asPublic));
    const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), Buffer.from(asPublic)]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAuthTag(Buffer.from(sealed.subarray(sealed.length - 16)));
    const opened = Buffer.concat([decipher.update(Buffer.from(sealed.subarray(0, sealed.length - 16))), decipher.final()]);
    expect(opened.subarray(0, opened.length - 1).toString("utf8")).toBe('{"up":"call"}');
    expect(opened[opened.length - 1]).toBe(0x02);

    // A message to the same browser is still the empty push.
    await send(h, conversationId, alice, [bob]);
    await settle();
    expect(calls[1]!.body.length).toBe(0);
    expect(calls[1]!.headers.get("content-encoding")).toBeNull();
  });

  it("rings only the person called, and only devices that have no socket open: the caller's own other device gets no push at all", async () => {
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const alice2 = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    const bob2 = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(alice2.id), ALICE, { platform: "fcm", token: "alice-second-device" });
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: "bob-open-device" });
    await h.call("PUT", nativePath(bob2.id), BOB, { platform: "fcm", token: "bob-closed-device" });
    await connect(h, BOB, bob);
    const conversationId = await direct(h);

    expect((await send(h, conversationId, alice, [alice2, bob, bob2], { call: true })).status).toBe(201);
    await settle();
    expect(calls.map((push) => (JSON.parse(push.text) as { message: { token: string; data?: unknown } }).message)).toEqual([
      expect.objectContaining({ token: "bob-closed-device", data: { up: "call" } }),
    ]);
    // An ordinary message does wake the caller's own closed device, as before.
    calls.length = 0;
    await send(h, conversationId, alice, [alice2, bob, bob2]);
    await settle();
    expect(calls.map((push) => (JSON.parse(push.text) as { message: { token: string } }).message.token).sort()).toEqual(["alice-second-device", "bob-closed-device"]);
  });

  it("lets one person ring a closed device only so often; past that the device gets the ordinary push", async () => {
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN });
    const conversationId = await direct(h);
    for (let i = 0; i < CALL_PUSH_LIMITS.perSenderPerWindow + 2; i++) {
      expect((await send(h, conversationId, alice, [bob], { call: true })).status).toBe(201);
      await settle();
    }
    const kinds = calls.map((push) => ((JSON.parse(push.text) as { message: { data?: unknown } }).message.data ? "call" : "message"));
    expect(kinds.filter((kind) => kind === "call")).toHaveLength(CALL_PUSH_LIMITS.perSenderPerWindow);
    expect(kinds.slice(CALL_PUSH_LIMITS.perSenderPerWindow)).toEqual(["message", "message"]);
    // The times are kept in the device's own mailbox, and go when the device is revoked.
    expect(h.mailbox(bob).count("call_pushes")).toBe(CALL_PUSH_LIMITS.perSenderPerWindow);
  });

  it("a call in a chat the person muted sends no push, like any message there", async () => {
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN });
    const conversationId = await direct(h);
    expect((await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${conversationId}/mute`, BOB, { until: "forever" })).status).toBe(200);
    await send(h, conversationId, alice, [bob], { call: true });
    await settle();
    expect(calls).toEqual([]);
  });

  it("a call from someone the person blocked (SF-1) wakes nothing: the offer is not handed over, so no push of any kind", async () => {
    withFcm(h);
    const { calls, fetcher } = recorder();
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", nativePath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN });
    const conversationId = await direct(h);
    expect((await h.call("PUT", `/v1/organizations/${ORG_A_PUBLIC}/blocks/${ALICE}`, BOB)).status).toBe(200);
    await send(h, conversationId, alice, [bob], { call: true });
    await settle();
    expect(calls).toEqual([]);
  });

  it("refuses a call hint on a send that is never stored or is only for one's own devices", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    const conversationId = await direct(h);
    expect((await send(h, conversationId, alice, [bob], { call: true, ephemeral: true })).status).toBe(422);
    expect((await send(h, conversationId, alice, [bob], { call: true, ownDevicesOnly: true })).status).toBe(422);
    expect((await send(h, conversationId, alice, [bob], { call: "yes" })).status).toBe(422);
    expect(h.mailbox(bob).count("envelopes")).toBe(0);
  });
});
