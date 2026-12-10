/**
 * Keeping the server's pool of one-time prekeys full (plan UP2: "the client
 * tops its one-time keys back up when fewer than 20 remain"), and rotating
 * the signed prekey by age.
 */
import {
  ONE_TIME_PREKEY_LOW,
  ONE_TIME_PREKEY_TARGET,
  SIGNED_PREKEY_MAX_AGE_MS,
  planTopUp,
  signedPreKeyIsStale,
} from "@web-console-next/lib/up/prekeys";
import { ApiError, settled, storeName, world } from "./harness";

describe("planTopUp", () => {
  it("the numbers are the plan's: below 20, back to 100", () => {
    expect(ONE_TIME_PREKEY_LOW).toBe(20);
    expect(ONE_TIME_PREKEY_TARGET).toBe(100);
  });

  it("uploads nothing while both kinds are at or above the mark", () => {
    expect(planTopUp({ oneTime: 100, kyberOneTime: 100 })).toEqual({ oneTime: 0, kyberOneTime: 0 });
    expect(planTopUp({ oneTime: 20, kyberOneTime: 20 })).toEqual({ oneTime: 0, kyberOneTime: 0 });
    expect(planTopUp({ oneTime: 20, kyberOneTime: 57 })).toEqual({ oneTime: 0, kyberOneTime: 0 });
  });

  it("returns both kinds to 100 once either falls below 20", () => {
    expect(planTopUp({ oneTime: 19, kyberOneTime: 19 })).toEqual({ oneTime: 81, kyberOneTime: 81 });
    expect(planTopUp({ oneTime: 19, kyberOneTime: 60 })).toEqual({ oneTime: 81, kyberOneTime: 40 });
    expect(planTopUp({ oneTime: 60, kyberOneTime: 3 })).toEqual({ oneTime: 40, kyberOneTime: 97 });
    expect(planTopUp({ oneTime: 0, kyberOneTime: 0 })).toEqual({ oneTime: 100, kyberOneTime: 100 });
  });

  it("never asks for a negative or oversized upload", () => {
    expect(planTopUp({ oneTime: 5, kyberOneTime: 250 })).toEqual({ oneTime: 95, kyberOneTime: 0 });
    expect(planTopUp({ oneTime: -4, kyberOneTime: Number.NaN })).toEqual({ oneTime: 100, kyberOneTime: 100 });
  });
});

describe("signedPreKeyIsStale", () => {
  it("is stale after thirty days, not at thirty", () => {
    const made = 1_000_000;
    expect(signedPreKeyIsStale(made, made + SIGNED_PREKEY_MAX_AGE_MS)).toBe(false);
    expect(signedPreKeyIsStale(made, made + SIGNED_PREKEY_MAX_AGE_MS + 1)).toBe(true);
    expect(SIGNED_PREKEY_MAX_AGE_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe("the device session's top-up", () => {
  async function ready() {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    return { w, session, device: w.server.devices[0]! };
  }

  it("asks for the counts on start and, with a full pool, uploads nothing", async () => {
    const { w } = await ready();
    expect(w.server.countRequests).toBe(1);
    expect(w.server.uploads).toHaveLength(0);
  });

  it("generates and uploads exactly what is missing when the pool is low", async () => {
    const { w, session, device } = await ready();
    device.oneTime = 7;
    device.kyberOneTime = 19;
    const before = { ...w.browser.stores.get(storeName())! };

    const result = await session.maintainPreKeys();
    expect(result).toEqual({ uploaded: { oneTime: 93, kyberOneTime: 81 }, rotatedSignedPreKey: false });
    expect(w.server.uploads).toHaveLength(1);
    const { body } = w.server.uploads[0]!;
    expect(body.oneTimePreKeys).toHaveLength(93);
    expect(body.kyberOneTimePreKeys).toHaveLength(81);
    expect(body.signedPreKey).toBeUndefined();
    expect(body.kyberLastResortPreKey).toBeUndefined();
    expect(device).toMatchObject({ oneTime: 100, kyberOneTime: 100 });
    // The private halves of what went up are in the store.
    const after = w.browser.stores.get(storeName())!;
    expect(after.preKeys - before.preKeys).toBe(93);
    expect(after.kyberPreKeys - before.kyberPreKeys).toBe(81);
    // No key id is used twice.
    const ids = [...body.oneTimePreKeys!, ...body.kyberOneTimePreKeys!].map((key) => key.keyId);
    const registered = w.server.registrations[0]!;
    const earlier = [...registered.oneTimePreKeys, ...registered.kyberOneTimePreKeys].map((key) => key.keyId);
    expect(new Set([...ids, ...earlier]).size).toBe(ids.length + earlier.length);
  });

  it("does nothing at exactly 20", async () => {
    const { w, session, device } = await ready();
    device.oneTime = 20;
    device.kyberOneTime = 20;
    expect(await session.maintainPreKeys()).toEqual({
      uploaded: { oneTime: 0, kyberOneTime: 0 },
      rotatedSignedPreKey: false,
    });
    expect(w.server.uploads).toHaveLength(0);
  });

  it("rotates the signed prekey and the Kyber last-resort key after thirty days, and records when", async () => {
    const { w, session, device } = await ready();
    const signedBefore = device.signedPreKeyId;
    const lastResortBefore = device.lastResortKeyId;
    w.clock.now += SIGNED_PREKEY_MAX_AGE_MS + 60_000;

    const result = await session.maintainPreKeys();
    expect(result).toEqual({ uploaded: { oneTime: 0, kyberOneTime: 0 }, rotatedSignedPreKey: true });
    const { body } = w.server.uploads[0]!;
    expect(body.signedPreKey).toBeDefined();
    expect(body.kyberLastResortPreKey).toBeDefined();
    expect(body.oneTimePreKeys).toBeUndefined();
    expect(device.signedPreKeyId).not.toBe(signedBefore);
    expect(device.lastResortKeyId).not.toBe(lastResortBefore);
    expect(session.state.status === "ready" && session.state.device.signedPreKeyAt).toBe(w.clock.now);

    // Not again until another thirty days have passed, including after a reload.
    await session.maintainPreKeys();
    expect(w.server.uploads).toHaveLength(1);
    await session.dispose();
    const again = w.session();
    await again.start();
    await settled(again);
    expect(w.server.uploads).toHaveLength(1);
  });

  it("a failed upload leaves the record alone and the next run tries again", async () => {
    const { w, session, device } = await ready();
    device.oneTime = 0;
    w.server.failNext.replenishPreKeys = new ApiError(503, "internal_error");
    expect(await session.maintainPreKeys()).toBeNull();
    expect(session.state.status).toBe("ready");
    expect(device.oneTime).toBe(0);
    await session.maintainPreKeys();
    expect(device.oneTime).toBe(100);
  });

  it("calls made while one is running are folded into one more run", async () => {
    const { w, session } = await ready();
    const counted = w.server.countRequests;
    await Promise.all([session.maintainPreKeys(), session.maintainPreKeys(), session.maintainPreKeys()]);
    expect(w.server.countRequests).toBe(counted + 2);
  });

  it("does nothing before the device is ready", async () => {
    const w = world();
    const session = w.session();
    expect(await session.maintainPreKeys()).toBeNull();
    expect(w.server.countRequests).toBe(0);
  });
});
