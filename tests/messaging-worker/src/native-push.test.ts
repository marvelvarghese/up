import { generateKeyPairSync } from "node:crypto";
import type { ConversationResponse } from "@saas/contracts/messaging";
import { resetNativePushCaches } from "../../../apps/messaging-worker/src/native-push";
import { ALICE, BOB, ORG_A_PUBLIC, createHarness, json, registerDevice, type Harness } from "./helpers";

// up-mesh MS-12: the native app's push token, and the content-free wake-up through APNs or FCM.

interface Envelope<T> {
  data: T;
}
const pushPath = (dev: string) => `/v1/organizations/${ORG_A_PUBLIC}/devices/${dev}/native-push`;
const APNS_TOKEN = "a".repeat(64);
const FCM_TOKEN = "fcm-token:APA91bExample_token-123";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

function recorder(statusFor: (url: string) => number) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: String(init?.body ?? "") });
    if (url.includes("oauth2")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    const status = statusFor(url);
    return status === 400 ? Response.json({ reason: "BadDeviceToken" }, { status }) : new Response(null, { status });
  }) as typeof fetch;
  return { calls, fetcher };
}

async function sendToBob(h: Harness, alice: { id: string }, bob: { id: string }): Promise<void> {
  const conv = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations`, ALICE, { kind: "direct", userId: BOB });
  const id = (await json<Envelope<ConversationResponse>>(conv)).data.conversation.id;
  const res = await h.call("POST", `/v1/organizations/${ORG_A_PUBLIC}/conversations/${id}/messages`, ALICE, {
    senderDeviceId: alice.id,
    envelopes: [{ deviceId: bob.id, type: 3, ciphertext: Buffer.from("secret-ciphertext").toString("base64") }],
  });
  expect(res.status).toBe(201);
}

describe("MS-12: native push", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetNativePushCaches();
  });
  afterEach(() => h.close());

  it("only the owner of an active device registers its token, and the token is checked", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    expect((await h.call("PUT", pushPath(alice.id), ALICE, { platform: "apns", token: APNS_TOKEN })).status).toBe(200);
    expect((await h.call("PUT", pushPath(alice.id), BOB, { platform: "apns", token: APNS_TOKEN })).status).toBe(404);
    for (const bad of [{ platform: "web", token: APNS_TOKEN }, { platform: "fcm", token: "" }, { platform: "fcm", token: "has spaces" }, { platform: "apns", token: "x".repeat(4097) }]) {
      expect((await h.call("PUT", pushPath(alice.id), ALICE, bad)).status).toBe(422);
    }
    expect(h.database.count("messaging_native_push")).toBe(1);
    expect((await h.call("DELETE", pushPath(alice.id), ALICE)).status).toBe(200);
    expect(h.database.count("messaging_native_push")).toBe(0);
  });

  it("sends nothing when neither service is configured", async () => {
    const { calls, fetcher } = recorder(() => 200);
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", pushPath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN });
    await sendToBob(h, alice, bob);
    expect(calls).toEqual([]);
  });

  it("wakes an offline iPhone through APNs with a content-free alert and a valid ES256 provider token; drops a token APNs says is gone", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    h.env.APNS_KEY_P8 = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    h.env.APNS_KEY_ID = "ABC123DEFG";
    h.env.APNS_TEAM_ID = "TEAM123456";
    h.env.APNS_TOPIC = "com.sourceplane.up";
    let status = 200;
    const { calls, fetcher } = recorder(() => status);
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", pushPath(bob.id), BOB, { platform: "apns", token: APNS_TOKEN });

    await sendToBob(h, alice, bob);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(`https://api.push.apple.com/3/device/${APNS_TOKEN}`);
    expect(call.headers.get("apns-topic")).toBe("com.sourceplane.up");
    expect(call.headers.get("apns-push-type")).toBe("alert");
    expect(JSON.parse(call.body)).toEqual({ aps: { alert: { title: "Up", body: "New message" }, sound: "default" } });
    expect(call.body).not.toContain("secret-ciphertext");

    const jwt = call.headers.get("authorization")!.replace(/^bearer /, "");
    const [head, claims, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(head!, "base64url").toString())).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString()).iss).toBe("TEAM123456");
    const key = await crypto.subtle.importKey("spki", pair.publicKey.export({ type: "spki", format: "der" }), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(sig!, "base64url"), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);

    status = 410;
    await sendToBob(h, alice, bob);
    expect(h.database.count("messaging_native_push")).toBe(0);
  });

  it("wakes an offline Android phone through FCM v1 with an OAuth token from the service account; drops an unregistered token", async () => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    h.env.FCM_SERVICE_ACCOUNT = JSON.stringify({
      project_id: "up-test",
      client_email: "push@up-test.iam.gserviceaccount.com",
      private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      token_uri: "https://oauth2.googleapis.com/token",
    });
    let status = 200;
    const { calls, fetcher } = recorder(() => status);
    h.env.PUSH_FETCH = fetcher;
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    const bob = await registerDevice(h, BOB, ORG_A_PUBLIC);
    await h.call("PUT", pushPath(bob.id), BOB, { platform: "fcm", token: FCM_TOKEN });

    await sendToBob(h, alice, bob);
    expect(calls.map((c) => c.url)).toEqual(["https://oauth2.googleapis.com/token", "https://fcm.googleapis.com/v1/projects/up-test/messages:send"]);
    const assertion = new URLSearchParams(calls[0]!.body).get("assertion")!;
    const [head, claims, sig] = assertion.split(".");
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toMatchObject({
      iss: "push@up-test.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    });
    const key = await crypto.subtle.importKey("spki", pair.publicKey.export({ type: "spki", format: "der" }), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, Buffer.from(sig!, "base64url"), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer ya29.test");
    expect(JSON.parse(calls[1]!.body)).toEqual({
      message: { token: FCM_TOKEN, notification: { title: "Up", body: "New message" }, android: { priority: "HIGH", notification: { tag: "up-new-message" } } },
    });

    status = 404;
    await sendToBob(h, alice, bob);
    expect(h.database.count("messaging_native_push")).toBe(0);
  });

  it("revoking the device removes its token", async () => {
    const alice = await registerDevice(h, ALICE, ORG_A_PUBLIC);
    await registerDevice(h, ALICE, ORG_A_PUBLIC);
    await h.call("PUT", pushPath(alice.id), ALICE, { platform: "fcm", token: FCM_TOKEN });
    const res = await h.call("DELETE", `/v1/organizations/${ORG_A_PUBLIC}/devices/${alice.id}`, ALICE);
    expect(res.status).toBeLessThan(300);
    expect(h.database.count("messaging_native_push")).toBe(0);
  });
});
