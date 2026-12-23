/**
 * The first-run state machine (up-messenger UP2): what a browser does after
 * sign-in to become, and stay, one of the member's devices. Every case the
 * design names: fresh, already registered, a device elsewhere, revoked, a
 * second tab, no IndexedDB.
 */
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { fromBase64 } from "@web-console-next/lib/up/base64";
import { parseDeviceRecord } from "@web-console-next/lib/up/device-record";
import { errorCode, type DeviceSession } from "@web-console-next/lib/up/device-session";
import { ApiError, ORG, USER, identityBytes, settled, storeName, world } from "./harness";

const statuses = (session: DeviceSession) => {
  const seen: string[] = [session.state.status];
  session.subscribe(() => {
    const status = session.state.status === "starting" ? `starting:${session.state.step}` : session.state.status;
    if (seen[seen.length - 1] !== status) seen.push(status);
  });
  return seen;
};

describe("a fresh browser", () => {
  it("creates an identity, registers one device with 100 + 100 one-time keys, and remembers its id in the store", async () => {
    const w = world();
    const session = w.session();
    const seen = statuses(session);
    await session.start();
    const state = await settled(session);

    expect(seen).toEqual(["starting", "starting:opening", "starting:checking", "starting:generating", "starting:registering", "ready"]);
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.firstRun).toBe(true);
    expect(state.persisted).toBe(true);
    expect(state.libsignal).toBe("v0.0.0-test");

    expect(w.server.registrations).toHaveLength(1);
    const body = w.server.registrations[0]!;
    expect(body.name).toBe("Chrome on macOS");
    expect(body.oneTimePreKeys).toHaveLength(100);
    expect(body.kyberOneTimePreKeys).toHaveLength(100);
    expect(body.replaceIdentity).toBeUndefined();
    expect(fromBase64(body.identityKey)).toEqual(identityBytes(1));
    expect(fromBase64(body.signedPreKey.publicKey)).toHaveLength(MESSAGING_LIMITS.ecPublicKeyBytes);
    expect(fromBase64(body.signedPreKey.signature)).toHaveLength(MESSAGING_LIMITS.signatureBytes);
    expect(fromBase64(body.kyberLastResortPreKey.publicKey)).toHaveLength(MESSAGING_LIMITS.kyberPublicKeyBytes);
    expect(fromBase64(body.kyberOneTimePreKeys[0]!.publicKey)).toHaveLength(MESSAGING_LIMITS.kyberPublicKeyBytes);
    expect(fromBase64(body.oneTimePreKeys[0]!.publicKey)).toHaveLength(MESSAGING_LIMITS.ecPublicKeyBytes);
    // An EC one-time key is unsigned: nothing but its id and public half goes up.
    expect(Object.keys(body.oneTimePreKeys[0]!).sort()).toEqual(["keyId", "publicKey"]);

    // The device id is written inside the crypto store, with the keys.
    const stored = w.browser.stores.get(storeName())!;
    const record = parseDeviceRecord(stored.appData, { orgId: ORG, userId: USER })!;
    expect(record.deviceId).toBe(w.server.devices[0]!.id);
    expect(record.deviceId).toBe(state.device.deviceId);
    expect(record.noticeSeenAt).toBeNull();
    expect(record.signedPreKeyAt).toBe(w.clock.now);
    // The store is named for the workspace and the member; its address name is the member.
    expect([...w.browser.stores.keys()]).toEqual([`${ORG}.${USER}`]);
  });

  it("takes the device number the server assigns", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    const state = await settled(first);
    expect(state.status === "ready" && state.device.deviceNumber).toBe(1);
    expect(w.browser.stores.get(storeName())!.deviceId).toBe(1);

    const assigned = world();
    assigned.server.assignDeviceNumber = 7;
    const second = assigned.session();
    await second.start();
    const next = await settled(second);
    expect(next.status === "ready" && next.device.deviceNumber).toBe(7);
    expect(assigned.browser.stores.get(storeName())!.deviceId).toBe(7);
  });

  it("says whether the browser granted persistent storage", async () => {
    const w = world();
    w.browser.persist = false;
    const session = w.session();
    await session.start();
    const state = await settled(session);
    expect(state.status === "ready" && state.persisted).toBe(false);
  });

  it("dismissing the notice is remembered across a reload", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    w.clock.now += 5_000;
    await session.acknowledgeNotice();
    expect(session.state.status === "ready" && session.state.firstRun).toBe(false);
    await session.dispose();

    const again = w.session();
    await again.start();
    const state = await settled(again);
    expect(state.status === "ready" && state.firstRun).toBe(false);
    expect(state.status === "ready" && state.device.noticeSeenAt).toBe(w.clock.now);
  });
});

describe("a registered browser", () => {
  it("opens as the same device: no second registration, no new keys", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    const before = await settled(first);
    await first.dispose();
    const keysBefore = { ...w.browser.stores.get(storeName())! };

    const session = w.session();
    const seen = statuses(session);
    await session.start();
    const state = await settled(session);

    expect(seen).toEqual(["starting", "starting:opening", "starting:checking", "ready"]);
    expect(w.server.registrations).toHaveLength(1);
    expect(state.status === "ready" && before.status === "ready" && state.device.deviceId === before.device.deviceId).toBe(true);
    const keysAfter = w.browser.stores.get(storeName())!;
    expect(keysAfter.preKeys).toBe(keysBefore.preKeys);
    expect(keysAfter.kyberPreKeys).toBe(keysBefore.kyberPreKeys);
    expect(keysAfter.signedPreKeys).toBe(keysBefore.signedPreKeys);
  });

  it("takes back a device whose registration answer never arrived, instead of registering twice", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    await settled(first);
    await first.dispose();
    // The tab closed between the server's 201 and the record being written.
    w.browser.stores.get(storeName())!.appData = "";

    const session = w.session();
    await session.start();
    const state = await settled(session);
    expect(state.status).toBe("ready");
    expect(w.server.registrations).toHaveLength(1);
    expect(w.server.devices).toHaveLength(1);
    expect(state.status === "ready" && state.device.deviceId).toBe(w.server.devices[0]!.id);
  });

  it("ignores a record written for another workspace or member", () => {
    const record = JSON.stringify({
      v: 1,
      orgId: "org_ffffffffffffffffffffffffffffffff",
      userId: USER,
      deviceId: "dev_00000000000000000000000000000001",
      deviceNumber: 1,
      registeredAt: "2026-12-10T10:00:00.000Z",
      signedPreKeyAt: 1,
      noticeSeenAt: null,
    });
    expect(parseDeviceRecord(record, { orgId: ORG, userId: USER })).toBeNull();
    expect(parseDeviceRecord("not json", { orgId: ORG, userId: USER })).toBeNull();
    expect(parseDeviceRecord("", { orgId: ORG, userId: USER })).toBeNull();
  });
});

describe("a registered browser with no network (up-flow FL-6)", () => {
  async function offline() {
    const w = world();
    const first = w.session();
    await first.start();
    const before = await settled(first);
    await first.dispose();
    w.server.failNext.listDevices = new ApiError(0, "network_error", "Failed to fetch");
    const session = w.session();
    await session.start();
    return { w, session, before, state: await settled(session) };
  }

  it("opens as the device it already is, registering nothing", async () => {
    const { w, before, state } = await offline();
    expect(state.status).toBe("ready");
    expect(state.status === "ready" && before.status === "ready" && state.device.deviceId === before.device.deviceId).toBe(true);
    expect(w.server.registrations).toHaveLength(1);
  });

  it("back online, the server is asked: still a device, nothing changes", async () => {
    const { session } = await offline();
    await session.confirm();
    expect(session.state.status).toBe("ready");
  });

  it("back online, a device revoked meanwhile is told so", async () => {
    const { w, session } = await offline();
    w.server.devices[0]!.revokedAt = w.server.now;
    await session.confirm();
    expect(session.state.status).toBe("revoked");
  });

  it("asked while still unreachable: stays open, and is asked again the next time", async () => {
    const { w, session } = await offline();
    w.server.failNext.listDevices = new ApiError(0, "network_error", "Failed to fetch");
    await session.confirm();
    expect(session.state.status).toBe("ready");
    w.server.devices[0]!.revokedAt = w.server.now;
    await session.confirm();
    expect(session.state.status).toBe("revoked");
  });

  it("a session that opened with the server's word asks nothing more", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    w.server.devices[0]!.revokedAt = w.server.now;
    await session.confirm();
    expect(session.state.status).toBe("ready");
  });

  it("a refusal from the server is still a failure, not an offline start", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    await settled(first);
    await first.dispose();
    w.server.failNext.listDevices = new ApiError(503, "internal_error", "Service unavailable");
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("error");
  });
});

describe("a member who already has a device elsewhere", () => {
  it("is told before any key is generated, and nothing is registered", async () => {
    const w = world();
    w.server.seedOtherDevice();
    const session = w.session();
    await session.start();
    const state = await settled(session);
    expect(state.status).toBe("identity_mismatch");
    expect(w.server.registrations).toHaveLength(0);
    expect(w.browser.stores.get(storeName())!.preKeys).toBe(0);
  });

  it("starting over sends replaceIdentity and signs the other devices out", async () => {
    const w = world();
    const other = w.server.seedOtherDevice();
    const session = w.session();
    await session.start();
    await settled(session);

    await session.startOver();
    const state = await settled(session);
    expect(state.status).toBe("ready");
    expect(w.server.registrations).toHaveLength(1);
    expect(w.server.registrations[0]!.replaceIdentity).toBe(true);
    expect(other.revokedAt).not.toBeNull();
    expect(state.status === "ready" && state.firstRun).toBe(true);
  });

  it("a 409 from the server (a device registered meanwhile) lands in the same state", async () => {
    const w = world();
    w.server.failNext.registerDevice = new ApiError(409, "identity_key_mismatch");
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("identity_mismatch");
    // The request was made without replaceIdentity; nothing was recorded here.
    expect(w.browser.stores.get(storeName())!.appData).toBe("");

    await session.startOver();
    expect((await settled(session)).status).toBe("ready");
    expect(w.server.registrations.at(-1)!.replaceIdentity).toBe(true);
  });

  it("the device limit is its own state", async () => {
    const w = world();
    w.server.maxDevices = 0;
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("device_limit");
  });
});

describe("a browser whose device the server no longer knows", () => {
  async function revoked() {
    const w = world();
    const first = w.session();
    await first.start();
    await settled(first);
    await first.dispose();
    w.server.devices[0]!.revokedAt = w.server.now;
    const session = w.session();
    await session.start();
    return { w, session, state: await settled(session) };
  }

  it("says it was revoked and registers nothing by itself", async () => {
    const { w, state } = await revoked();
    expect(state.status).toBe("revoked");
    expect(w.server.registrations).toHaveLength(1);
  });

  it("registering again keeps the identity and uploads fresh prekeys", async () => {
    const { w, session } = await revoked();
    await session.registerAgain();
    const state = await settled(session);
    expect(state.status).toBe("ready");
    expect(w.server.registrations).toHaveLength(2);
    expect(w.server.registrations[1]!.identityKey).toBe(w.server.registrations[0]!.identityKey);
    expect(w.server.registrations[1]!.signedPreKey.keyId).not.toBe(w.server.registrations[0]!.signedPreKey.keyId);
    expect(state.status === "ready" && state.device.deviceId).toBe(w.server.devices[1]!.id);
    expect(state.status === "ready" && state.firstRun).toBe(true);
  });

  it("revoked because another browser started over: registering again meets the mismatch", async () => {
    const { w, session } = await revoked();
    w.server.seedOtherDevice();
    await session.registerAgain();
    expect((await settled(session)).status).toBe("identity_mismatch");
    expect(w.server.registrations).toHaveLength(1);
  });

  it("with sessions bound to the old device number, registering again starts a new identity", async () => {
    const { w, session } = await revoked();
    w.browser.stores.get(storeName())!.sessions = 3;
    w.server.assignDeviceNumber = 2;
    await session.registerAgain();
    const state = await settled(session);
    expect(state.status).toBe("ready");
    expect(w.server.registrations[1]!.identityKey).not.toBe(w.server.registrations[0]!.identityKey);
    expect(w.browser.stores.get(storeName())!.sessions).toBe(0);
    expect(w.browser.stores.get(storeName())!.deviceId).toBe(2);
  });

  it("revoked while open: the next top-up notices", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    w.server.devices[0]!.revokedAt = w.server.now;
    expect(await session.maintainPreKeys()).toBeNull();
    expect(session.state.status).toBe("revoked");
  });
});

describe("a second tab", () => {
  it("cannot open the store and says Up is open elsewhere", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    await settled(first);

    const second = w.session();
    await second.start();
    expect(await settled(second)).toEqual({ status: "locked", displaced: false });
    expect(w.server.registrations).toHaveLength(1);
  });

  it("Use here: the first tab lets go and says so, the second becomes the device", async () => {
    const w = world();
    const first = w.session();
    await first.start();
    const original = await settled(first);
    const second = w.session();
    await second.start();
    await settled(second);

    await second.useHere();
    const state = await settled(second);
    expect(state.status).toBe("ready");
    expect(first.state).toEqual({ status: "locked", displaced: true });
    expect(w.server.registrations).toHaveLength(1);
    expect(state.status === "ready" && original.status === "ready" && state.device.deviceId === original.device.deviceId).toBe(true);

    // And back again.
    await first.useHere();
    expect((await settled(first)).status).toBe("ready");
    expect(second.state).toEqual({ status: "locked", displaced: true });
  });

  it("Use here with no answer from the other tab still ends in a state the member can act on", async () => {
    const w = world();
    w.browser.locks.add(storeName()); // held by something that does not listen
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("locked");
    await session.useHere();
    expect((await settled(session)).status).toBe("locked");
  });
});

describe("a browser that cannot store keys", () => {
  it("IndexedDB missing: says so, opens nothing, registers nothing", async () => {
    const w = world();
    w.browser.indexedDb = false;
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("no_storage");
    expect(w.browser.opens).toBe(0);
    expect(w.server.registrations).toHaveLength(0);
    expect(w.server.listRequests).toBe(0);
  });

  it("IndexedDB refusing inside the worker lands in the same state", async () => {
    const w = world();
    w.browser.failOpenWith = "storage_unavailable";
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("no_storage");
  });

  it("a probe that throws counts as no storage", async () => {
    const w = world();
    const session = w.session({
      storageAvailable: async () => {
        throw new Error("SecurityError");
      },
    });
    await session.start();
    expect((await settled(session)).status).toBe("no_storage");
  });

  it("try again works once storage is allowed", async () => {
    const w = world();
    w.browser.indexedDb = false;
    const session = w.session();
    await session.start();
    await settled(session);
    w.browser.indexedDb = true;
    await session.retry();
    expect((await settled(session)).status).toBe("ready");
  });
});

describe("failures", () => {
  it("the server unreachable is an error the member can retry, with the store kept open", async () => {
    const w = world();
    w.server.failNext.listDevices = new ApiError(0, "network_error", "Failed to fetch");
    const session = w.session();
    await session.start();
    expect(await settled(session)).toEqual({ status: "error", code: "network_error", message: "Failed to fetch" });
    await session.retry();
    expect((await settled(session)).status).toBe("ready");
    expect(w.browser.opens).toBe(1);
  });

  it("a failed registration can be retried and ends with one device", async () => {
    const w = world();
    w.server.failNext.registerDevice = new ApiError(503, "internal_error", "Service unavailable");
    const session = w.session();
    await session.start();
    expect((await settled(session)).status).toBe("error");
    await session.retry();
    expect((await settled(session)).status).toBe("ready");
    expect(w.server.devices).toHaveLength(1);
  });

  it("a crypto worker failure is reported by its code", async () => {
    const w = world();
    w.browser.failOpenWith = "corrupt_state";
    const session = w.session();
    await session.start();
    const state = await settled(session);
    expect(state.status === "error" && state.code).toBe("corrupt_state");
  });

  it("errorCode reads API and crypto errors alike", () => {
    expect(errorCode(new ApiError(409, "identity_key_mismatch"))).toBe("identity_key_mismatch");
    expect(errorCode(new Error("plain"))).toBe("unknown");
    expect(errorCode(null)).toBe("unknown");
  });
});

describe("signing this device out", () => {
  it("revokes it on the server, deletes the store, and ends signed out", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    await session.signOutThisDevice();
    expect(session.state).toEqual({ status: "signed_out" });
    expect(w.server.devices[0]!.revokedAt).not.toBeNull();
    expect(w.browser.stores.has(storeName())).toBe(false);
    expect(w.browser.locks.has(storeName())).toBe(false);
  });

  it("keeps the keys when the server could not be told", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    w.server.failNext.revokeDevice = new ApiError(0, "network_error", "Failed to fetch");
    await expect(session.signOutThisDevice()).rejects.toThrow("Failed to fetch");
    expect(session.state.status).toBe("ready");
    expect(w.browser.stores.has(storeName())).toBe(true);
  });

  it("a device the server already dropped is still wiped here", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    w.server.devices[0]!.revokedAt = w.server.now;
    await session.signOutThisDevice();
    expect(session.state).toEqual({ status: "signed_out" });
    expect(w.browser.stores.has(storeName())).toBe(false);
  });
});

describe("leaving the page", () => {
  it("dispose releases the store so the next page can open it", async () => {
    const w = world();
    const session = w.session();
    await session.start();
    await settled(session);
    await session.dispose();
    expect(w.browser.locks.has(storeName())).toBe(false);
  });

  it("a session disposed while opening closes the store it was handed", async () => {
    const w = world();
    const session = w.session();
    const starting = session.start();
    await session.dispose();
    await starting;
    expect(w.browser.locks.has(storeName())).toBe(false);
    expect(w.server.registrations).toHaveLength(0);
  });
});
