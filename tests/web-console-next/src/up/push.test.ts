import {
  serializePushSubscription,
  urlBase64ToUint8Array,
} from "@/lib/up/push";
import { GET as getManifest } from "@/app/manifest.webmanifest/route";

describe("UP-16 Web Push & PWA helpers", () => {
  it("converts base64url VAPID public keys to Uint8Array bytes", () => {
    // 65-byte uncompressed P-256 point starting with 0x04
    const bytes = new Uint8Array(65);
    bytes[0] = 0x04;
    bytes.fill(0x5a, 1);
    const b64url = Buffer.from(bytes).toString("base64url");
    const decoded = urlBase64ToUint8Array(b64url);
    expect(decoded.byteLength).toBe(65);
    expect(decoded[0]).toBe(0x04);
    expect(decoded[64]).toBe(0x5a);
  });

  it("serializes a PushSubscription to the PutPushSubscriptionRequest shape", () => {
    const fakeSub = {
      endpoint: "https://push.example.com/sub/abc",
      toJSON: () => ({
        endpoint: "https://push.example.com/sub/abc",
        keys: { p256dh: "PUBKEY", auth: "AUTHSECRET" },
      }),
    } as unknown as PushSubscription;

    expect(serializePushSubscription(fakeSub)).toEqual({
      endpoint: "https://push.example.com/sub/abc",
      keys: { p256dh: "PUBKEY", auth: "AUTHSECRET" },
    });

    const incomplete = {
      endpoint: "https://push.example.com/sub/abc",
      toJSON: () => ({ endpoint: "https://push.example.com/sub/abc", keys: {} }),
    } as unknown as PushSubscription;
    expect(serializePushSubscription(incomplete)).toBeNull();
  });

  it("serves an installable PWA manifest with standalone display and 192/512/maskable icons", async () => {
    const res = getManifest();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/manifest+json");
    const manifest = JSON.parse(await res.text()) as {
      start_url: string;
      display: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sizes: "192x192", purpose: "any" }),
        expect.objectContaining({ sizes: "512x512", purpose: "any" }),
        expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
      ]),
    );
  });
});
