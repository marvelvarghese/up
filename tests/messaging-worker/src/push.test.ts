import { isPushServiceEndpoint } from "../../../apps/messaging-worker/src/vapid";
import type {
  ConversationResponse,
  DeletePushSubscriptionResponse,
  PushConfigResponse,
  PutPushSubscriptionResponse,
  SendMessageResponse,
} from "@saas/contracts/messaging";
import { buildVapidAuthorizationHeader } from "../../../apps/messaging-worker/src/vapid.js";
import {
  ALICE,
  BOB,
  ORG_A_PUBLIC,
  connect,
  createHarness,
  json,
  registerDevice,
  type Harness,
} from "./helpers";

interface Envelope<T> {
  data: T;
  meta: { requestId: string; cursor: string | null };
}

interface ErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

const pushConfigPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/push/config`;
const subPath = (deviceId: string, org = ORG_A_PUBLIC) =>
  `/v1/organizations/${org}/devices/${deviceId}/push-subscription`;
const conversationsPath = (org = ORG_A_PUBLIC) => `/v1/organizations/${org}/conversations`;

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function generateVapidKeyPair(): Promise<{ publicKey: string; privateKey: string; cryptoPublicKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const rawPub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  const jwkPriv = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  return {
    publicKey: base64Url(rawPub),
    privateKey: jwkPriv.d!,
    cryptoPublicKey: kp.publicKey,
  };
}

const SAMPLE_SUB = {
  endpoint: "https://fcm.googleapis.com/fcm/send/example-token-12345",
  keys: {
    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
};

describe("messaging-worker Web Push (UP-16)", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it("reports push disabled when VAPID secrets are not configured, and enabled when set", async () => {
    const offRes = await h.call("GET", pushConfigPath(), ALICE);
    expect(offRes.status).toBe(200);
    const offBody = await json<Envelope<PushConfigResponse>>(offRes);
    expect(offBody.data).toEqual({ enabled: false, vapidPublicKey: null });

    const vapid = await generateVapidKeyPair();
    h.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    h.env.VAPID_PRIVATE_KEY = vapid.privateKey;

    const onRes = await h.call("GET", pushConfigPath(), ALICE);
    expect(onRes.status).toBe(200);
    const onBody = await json<Envelope<PushConfigResponse>>(onRes);
    expect(onBody.data).toEqual({ enabled: true, vapidPublicKey: vapid.publicKey });
  });

  it("signs RFC 8292 VAPID ES256 JWT verifiable with the public key", async () => {
    const vapid = await generateVapidKeyPair();
    const header = await buildVapidAuthorizationHeader(
      SAMPLE_SUB.endpoint,
      vapid.publicKey,
      vapid.privateKey,
      "mailto:ops@example.com",
      1_700_000_000,
    );
    expect(header.startsWith("vapid t=")).toBe(true);
    const match = header.match(/^vapid t=([^,]+), k=(.+)$/);
    expect(match).not.toBeNull();
    const [, jwt, keyParam] = match!;
    expect(keyParam).toBe(vapid.publicKey);

    const [hB64, pB64, sB64] = jwt!.split(".");
    const parsedHeader = JSON.parse(Buffer.from(hB64!, "base64url").toString("utf8"));
    const parsedPayload = JSON.parse(Buffer.from(pB64!, "base64url").toString("utf8"));
    expect(parsedHeader).toEqual({ typ: "JWT", alg: "ES256" });
    expect(parsedPayload).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_700_043_200,
      sub: "mailto:ops@example.com",
    });

    const sigBytes = Buffer.from(sB64!, "base64url");
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.cryptoPublicKey,
      sigBytes,
      new TextEncoder().encode(`${hB64}.${pB64}`),
    );
    expect(valid).toBe(true);
  });

  it("HD-9: accepts only the endpoints of the browsers' push services", async () => {
    const device = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const put = (endpoint: string) => h.call("PUT", subPath(device.id), ALICE, { ...SAMPLE_SUB, endpoint });
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/abc",
    ]) {
      expect([endpoint, (await put(endpoint)).status]).toEqual([endpoint, 200]);
    }
    for (const endpoint of [
      "https://example.com/push",
      "https://internal.service.local/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/push",
      "https://fcm.googleapis.com.example.com/fcm/send/abc",
      "https://notfcm.googleapis.com/fcm/send/abc",
      "https://push.services.mozilla.com.evil.example/x",
      "https://.notify.windows.com/x",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "http://fcm.googleapis.com/fcm/send/abc",
    ]) {
      const res = await put(endpoint);
      expect([endpoint, res.status]).toEqual([endpoint, 422]);
    }
    // The last accepted one is what is stored.
    expect(h.database.db.prepare("SELECT endpoint FROM messaging_push_subscriptions").all()).toEqual([{ endpoint: "https://web.push.apple.com/abc" }]);
  });

  it("HD-9: tells a push service's endpoint from anything else", () => {
    expect(isPushServiceEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushServiceEndpoint("https://example.com/push")).toBe(false);
    expect(isPushServiceEndpoint("not a url")).toBe(false);
  });

  it("saves, updates, isolates, validates, and deletes device push subscriptions", async () => {
    const aliceDev = await registerDevice(h, ALICE, ORG_A_PUBLIC);

    // Rejects non-HTTPS endpoint
    const badRes = await h.call("PUT", subPath(aliceDev.id), ALICE, {
      ...SAMPLE_SUB,
      endpoint: "http://insecure.example.com/push",
    });
    expect(badRes.status).toBe(422);
    expect((await json<ErrorBody>(badRes)).error.code).toBe("validation_failed");

    // Bob cannot register a push subscription on Alice's device
    const bobPut = await h.call("PUT", subPath(aliceDev.id), BOB, SAMPLE_SUB);
    expect(bobPut.status).toBe(404);

    // Alice saves her device's subscription
    const putRes = await h.call("PUT", subPath(aliceDev.id), ALICE, SAMPLE_SUB);
    expect(putRes.status).toBe(200);
    const putBody = await json<Envelope<PutPushSubscriptionResponse>>(putRes);
    expect(putBody.data.subscribed).toBe(true);
    expect(h.database.count("messaging_push_subscriptions")).toBe(1);

    // Deleting removes it
    const delRes = await h.call("DELETE", subPath(aliceDev.id), ALICE);
    expect(delRes.status).toBe(200);
    expect((await json<Envelope<DeletePushSubscriptionResponse>>(delRes)).data.deleted).toBe(true);
    expect(h.database.count("messaging_push_subscriptions")).toBe(0);
  });

  it("sends a 0-byte content-free wake-up push ONLY to offline devices on non-ephemeral messages, and prunes 410 Gone", async () => {
    const vapid = await generateVapidKeyPair();
    h.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    h.env.VAPID_PRIVATE_KEY = vapid.privateKey;

    const pushCalls: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
    let pushStatus = 201;
    h.env.PUSH_FETCH = (async (input: RequestInfo | URL, init?: RequestInit) => {
      pushCalls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      return new Response(null, { status: pushStatus });
    }) as typeof fetch;

    const aliceDev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bobDev = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", subPath(bobDev.id), BOB, SAMPLE_SUB);

    // Create direct conversation
    const convRes = await h.call("POST", conversationsPath(), ALICE, { kind: "direct", userId: BOB });
    const convId = (await json<Envelope<ConversationResponse>>(convRes)).data.conversation.id;
    const msgPath = `${conversationsPath()}/${convId}/messages`;

    // 1. Ephemeral message to offline Bob -> NO push
    const ephRes = await h.call("POST", msgPath, ALICE, {
      senderDeviceId: aliceDev.id,
      ephemeral: true,
      envelopes: [{ deviceId: bobDev.id, type: 2, ciphertext: Buffer.from("typing").toString("base64") }],
    });
    expect(ephRes.status).toBe(201);
    expect(pushCalls).toHaveLength(0);

    // 2. Real message to offline Bob -> 1 content-free wake-up push!
    const sendRes = await h.call("POST", msgPath, ALICE, {
      senderDeviceId: aliceDev.id,
      ephemeral: false,
      envelopes: [{ deviceId: bobDev.id, type: 3, ciphertext: Buffer.from("secret-ciphertext").toString("base64") }],
    });
    expect(sendRes.status).toBe(201);
    const sent = await json<Envelope<SendMessageResponse>>(sendRes);
    expect(sent.data.envelopes).toHaveLength(1);
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]!.url).toBe(SAMPLE_SUB.endpoint);
    expect(pushCalls[0]!.method).toBe("POST");
    expect(pushCalls[0]!.body).toBeUndefined();
    expect(pushCalls[0]!.headers.get("content-length")).toBe("0");
    expect(pushCalls[0]!.headers.get("ttl")).toBe("86400");
    expect(pushCalls[0]!.headers.get("authorization")).toMatch(/^vapid t=[^,]+, k=/);

    // 3. Open Bob's WebSocket -> live delivery triggers NO push
    const bobSocket = await connect(h, BOB, bobDev);
    const liveRes = await h.call("POST", msgPath, ALICE, {
      senderDeviceId: aliceDev.id,
      ephemeral: false,
      envelopes: [{ deviceId: bobDev.id, type: 2, ciphertext: Buffer.from("live-msg").toString("base64") }],
    });
    expect(liveRes.status).toBe(201);
    expect(pushCalls).toHaveLength(1);
    bobSocket.close();

    // 4. Push service returns 410 Gone -> stale subscription is pruned from D1
    pushStatus = 410;
    const goneRes = await h.call("POST", msgPath, ALICE, {
      senderDeviceId: aliceDev.id,
      ephemeral: false,
      envelopes: [{ deviceId: bobDev.id, type: 2, ciphertext: Buffer.from("after-close").toString("base64") }],
    });
    expect(goneRes.status).toBe(201);
    expect(pushCalls).toHaveLength(2);
    expect(h.database.count("messaging_push_subscriptions")).toBe(0);
  });

  it("removes the push subscription when a device is revoked", async () => {
    const aliceDev = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    await h.call("PUT", subPath(aliceDev.id), ALICE, SAMPLE_SUB);
    expect(h.database.count("messaging_push_subscriptions")).toBe(1);

    const revRes = await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${aliceDev.id}`, ALICE);
    expect(revRes.status).toBe(200);
    expect(h.database.count("messaging_push_subscriptions")).toBe(0);
  });
});
