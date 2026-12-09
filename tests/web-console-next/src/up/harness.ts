/**
 * A browser and a server for the device session to run against, in memory.
 *
 * `FakeBrowser` is IndexedDB plus the Web Lock: stores survive `close()`, one
 * holder at a time. `FakeServer` is the messaging API's device and prekey
 * rules as the session sees them (packages/contracts/src/messaging.ts).
 */
import type {
  ListDevicesResponse,
  PreKeyCountResponse,
  PublicDevice,
  RegisterDeviceRequest,
  RegisterDeviceResponse,
  ReplenishPreKeysRequest,
  ReplenishPreKeysResponse,
} from "@saas/contracts/messaging";
import { toBase64 } from "@web-console-next/lib/up/base64";
import {
  DeviceSession,
  type CryptoPort,
  type DeviceSessionDeps,
  type DeviceState,
  type MessagingPort,
  type OpenStoreOptions,
  type TabChannel,
  type TakeoverMessage,
} from "@web-console-next/lib/up/device-session";

export const ORG = "org_00000000000000000000000000000001";
export const USER = "usr_000000000000000000000000000000aa";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

class CryptoFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "CryptoError";
  }
}

interface StoredState {
  identity: number;
  registrationId: number;
  deviceId: number;
  appData: string;
  sessions: number;
  nextKeyId: number;
  preKeys: number;
  kyberPreKeys: number;
  signedPreKeys: number;
  lastResortKeys: number;
}

export class FakeBrowser {
  readonly stores = new Map<string, StoredState>();
  readonly locks = new Set<string>();
  indexedDb = true;
  persist = true;
  /** Make the worker's own open of IndexedDB fail (the probe passed). */
  failOpenWith: string | null = null;
  private identities = 0;
  opens = 0;

  open = async (options: OpenStoreOptions): Promise<CryptoPort> => {
    this.opens++;
    if (this.failOpenWith) throw new CryptoFailure(this.failOpenWith);
    if (this.locks.has(options.storeName)) throw new CryptoFailure("store_locked");
    this.locks.add(options.storeName);
    let state = this.stores.get(options.storeName);
    const created = !state;
    if (!state) {
      state = {
        identity: ++this.identities,
        registrationId: 1000 + this.identities,
        deviceId: options.address.deviceId,
        appData: "",
        sessions: 0,
        nextKeyId: 1,
        preKeys: 0,
        kyberPreKeys: 0,
        signedPreKeys: 0,
        lastResortKeys: 0,
      };
      this.stores.set(options.storeName, state);
    }
    return new FakeCrypto(this, options.storeName, state, options.address.name, created);
  };
}

/** 33 bytes that stand for identity `n`'s public key. */
export function identityBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(33).fill(n);
  bytes[0] = 0x05;
  return bytes;
}

class FakeCrypto implements CryptoPort {
  readonly info: CryptoPort["info"];
  readonly persisted: boolean;
  private open = true;

  constructor(
    private readonly browser: FakeBrowser,
    private readonly storeName: string,
    private readonly state: StoredState,
    name: string,
    created: boolean,
  ) {
    this.persisted = browser.persist;
    this.info = {
      address: { name, deviceId: state.deviceId },
      registrationId: state.registrationId,
      identityKey: identityBytes(state.identity),
      created,
      appData: state.appData,
      libsignal: "v0.0.0-test",
    };
  }

  private use(): void {
    if (!this.open) throw new CryptoFailure("store_closed");
  }

  private key(size: number) {
    const keyId = this.state.nextKeyId++;
    return { keyId, publicKey: new Uint8Array(size).fill(keyId % 251), signature: new Uint8Array(64).fill(7) };
  }

  async generateSignedPreKey() {
    this.use();
    this.state.signedPreKeys++;
    return this.key(33);
  }
  async generateKyberPreKeys(count: number, options?: { lastResort?: boolean }) {
    this.use();
    if (options?.lastResort) this.state.lastResortKeys += count;
    else this.state.kyberPreKeys += count;
    return Array.from({ length: count }, () => this.key(1569));
  }
  async generatePreKeys(count: number) {
    this.use();
    this.state.preKeys += count;
    return Array.from({ length: count }, () => {
      const { keyId, publicKey } = this.key(33);
      return { keyId, publicKey };
    });
  }
  async setLocalDeviceId(deviceId: number) {
    this.use();
    if (deviceId !== this.state.deviceId && this.state.sessions > 0) throw new CryptoFailure("invalid_argument");
    this.state.deviceId = deviceId;
    return { name: this.info.address.name, deviceId };
  }
  async sessionCount() {
    this.use();
    return this.state.sessions;
  }
  async setAppData(value: string) {
    this.use();
    this.state.appData = value;
  }
  async close() {
    if (!this.open) return;
    this.open = false;
    this.browser.locks.delete(this.storeName);
  }
  async destroy() {
    this.browser.stores.delete(this.storeName);
    await this.close();
  }
}

export interface ServerDevice extends PublicDevice {
  deviceNumber?: number;
  oneTime: number;
  kyberOneTime: number;
  signedPreKeyId: number;
  lastResortKeyId: number;
}

export class FakeServer implements MessagingPort {
  devices: ServerDevice[] = [];
  registrations: RegisterDeviceRequest[] = [];
  uploads: { deviceId: string; body: ReplenishPreKeysRequest }[] = [];
  countRequests = 0;
  listRequests = 0;
  /** Thrown by the next call of that name, once. */
  failNext: Partial<Record<keyof MessagingPort, ApiError>> = {};
  /** When set, registered devices carry this `deviceNumber`. */
  assignDeviceNumber: number | null = null;
  maxDevices = 10;
  now = "2026-12-10T10:00:00.000Z";
  private serial = 0;

  private take(name: keyof MessagingPort): void {
    const error = this.failNext[name];
    if (error) {
      delete this.failNext[name];
      throw error;
    }
  }

  private active(): ServerDevice[] {
    return this.devices.filter((device) => !device.revokedAt);
  }

  /** A device registered from some other browser, with another identity. */
  seedOtherDevice(identity = 99): ServerDevice {
    const device: ServerDevice = {
      id: `dev_${String(++this.serial).padStart(32, "f")}`,
      name: "Firefox on Windows",
      registrationId: 4000 + this.serial,
      identityKey: toBase64(identityBytes(identity)),
      createdAt: this.now,
      lastSeenAt: this.now,
      revokedAt: null,
      oneTime: 100,
      kyberOneTime: 100,
      signedPreKeyId: 1,
      lastResortKeyId: 2,
    };
    this.devices.push(device);
    return device;
  }

  async registerDevice(body: RegisterDeviceRequest): Promise<RegisterDeviceResponse> {
    this.take("registerDevice");
    this.registrations.push(body);
    const others = this.active().filter((device) => device.identityKey !== body.identityKey);
    const revokedDeviceIds: string[] = [];
    if (others.length > 0) {
      if (!body.replaceIdentity) throw new ApiError(409, "identity_key_mismatch", "A different identity key is registered");
      for (const device of others) {
        device.revokedAt = this.now;
        revokedDeviceIds.push(device.id);
      }
    }
    if (this.active().length >= this.maxDevices) throw new ApiError(409, "device_limit_reached", "Too many devices");
    const device: ServerDevice = {
      id: `dev_${String(++this.serial).padStart(32, "0")}`,
      name: body.name,
      registrationId: body.registrationId,
      identityKey: body.identityKey,
      createdAt: this.now,
      lastSeenAt: this.now,
      revokedAt: null,
      oneTime: body.oneTimePreKeys.length,
      kyberOneTime: body.kyberOneTimePreKeys.length,
      signedPreKeyId: body.signedPreKey.keyId,
      lastResortKeyId: body.kyberLastResortPreKey.keyId,
      ...(this.assignDeviceNumber !== null ? { deviceNumber: this.assignDeviceNumber } : {}),
    };
    this.devices.push(device);
    return { device, revokedDeviceIds, prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime } };
  }

  async listDevices(): Promise<ListDevicesResponse> {
    this.listRequests++;
    this.take("listDevices");
    return { devices: this.active() };
  }

  async revokeDevice(deviceId: string): Promise<unknown> {
    this.take("revokeDevice");
    const device = this.active().find((candidate) => candidate.id === deviceId);
    if (!device) throw new ApiError(404, "not_found", "Not found");
    device.revokedAt = this.now;
    return { device };
  }

  async getPreKeyCount(deviceId: string): Promise<PreKeyCountResponse> {
    this.countRequests++;
    this.take("getPreKeyCount");
    const device = this.active().find((candidate) => candidate.id === deviceId);
    if (!device) throw new ApiError(404, "not_found", "Not found");
    return { prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime } };
  }

  async replenishPreKeys(deviceId: string, body: ReplenishPreKeysRequest): Promise<ReplenishPreKeysResponse> {
    this.take("replenishPreKeys");
    const device = this.active().find((candidate) => candidate.id === deviceId);
    if (!device) throw new ApiError(404, "not_found", "Not found");
    this.uploads.push({ deviceId, body });
    device.oneTime += body.oneTimePreKeys?.length ?? 0;
    device.kyberOneTime += body.kyberOneTimePreKeys?.length ?? 0;
    if (body.signedPreKey) device.signedPreKeyId = body.signedPreKey.keyId;
    if (body.kyberLastResortPreKey) device.lastResortKeyId = body.kyberLastResortPreKey.keyId;
    return { prekeys: { oneTime: device.oneTime, kyberOneTime: device.kyberOneTime } };
  }
}

/** A BroadcastChannel between sessions in one test: delivered on the next tick, not to the sender. */
export class FakeTabs {
  private readonly listeners = new Map<object, (message: TakeoverMessage) => void>();

  channel(): TabChannel {
    const self = {};
    return {
      post: (message) => {
        for (const [owner, listener] of this.listeners) {
          if (owner !== self) queueMicrotask(() => listener(message));
        }
      },
      subscribe: (listener) => {
        this.listeners.set(self, listener);
        return () => this.listeners.delete(self);
      },
      close: () => this.listeners.delete(self),
    };
  }
}

export interface World {
  browser: FakeBrowser;
  server: FakeServer;
  tabs: FakeTabs;
  clock: { now: number };
  session(overrides?: Partial<DeviceSessionDeps>): DeviceSession;
}

export function world(): World {
  const browser = new FakeBrowser();
  const server = new FakeServer();
  const tabs = new FakeTabs();
  const clock = { now: Date.parse("2026-12-10T10:00:00.000Z") };
  return {
    browser,
    server,
    tabs,
    clock,
    session: (overrides = {}) =>
      new DeviceSession({
        orgId: ORG,
        userId: USER,
        openStore: browser.open,
        api: server,
        deviceName: () => "Chrome on macOS",
        storageAvailable: async () => browser.indexedDb,
        now: () => clock.now,
        channel: tabs.channel(),
        takeoverWaitMs: 50,
        ...overrides,
      }),
  };
}

/** The session's state once it has stopped working. */
export async function settled(session: DeviceSession): Promise<DeviceState> {
  for (let i = 0; i < 200 && session.state.status === "starting"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  // Let the top-up that `ready` started finish, so its requests are counted.
  await session.idle();
  return session.state;
}

export function storeName(): string {
  return `${ORG}.${USER}`;
}
