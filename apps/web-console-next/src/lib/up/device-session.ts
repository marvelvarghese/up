/**
 * This browser as a device: the first-run state machine (up-messenger design
 * §3.4 "First run", plan UP2).
 *
 * After sign-in, once per browser per workspace: open (or create) the crypto
 * store, register it with the server as a device with a full set of prekeys,
 * remember the device id inside the store, and from then on keep the server's
 * pool of one-time keys topped up.
 *
 * Everything it touches is injected (the crypto store, the API, the clock,
 * the tab channel), so the whole machine runs under Node in the tests. It
 * imports no React and no libsignal. Only PUBLIC keys pass through here; the
 * private halves never leave the crypto worker, and nothing in this file logs
 * a key.
 */

import { t } from "../i18n";
import type {
  KyberPreKey,
  ListDevicesResponse,
  OneTimePreKey,
  PreKeyCountResponse,
  PublicDevice,
  RegisterDeviceRequest,
  RegisterDeviceResponse,
  ReplenishPreKeysRequest,
  ReplenishPreKeysResponse,
  SignedPreKey,
} from "@saas/contracts/messaging";
import { toBase64 } from "./base64";
import {
  DEVICE_RECORD_VERSION,
  cryptoStoreName,
  deviceNumberOf,
  parseDeviceRecord,
  serializeDeviceRecord,
  type DeviceRecord,
} from "./device-record";
import { ONE_TIME_PREKEY_TARGET, planTopUp, signedPreKeyIsStale } from "./prekeys";

// ---------------------------------------------------------------------------
// Ports: what the machine needs from the outside
// ---------------------------------------------------------------------------

interface PublicKeyOut {
  keyId: number;
  publicKey: Uint8Array;
}
interface SignedKeyOut extends PublicKeyOut {
  signature: Uint8Array;
}

/** The part of `@saas/crypto`'s `CryptoClient` this machine drives. */
export interface CryptoPort {
  readonly info: {
    address: { name: string; deviceId: number };
    registrationId: number;
    identityKey: Uint8Array;
    created: boolean;
    appData: string;
    libsignal: string;
  };
  /** Whether the browser granted persistent storage. */
  readonly persisted: boolean;
  generateSignedPreKey(): Promise<SignedKeyOut>;
  generateKyberPreKeys(count: number, options?: { lastResort?: boolean }): Promise<SignedKeyOut[]>;
  generatePreKeys(count: number): Promise<PublicKeyOut[]>;
  setLocalDeviceId(deviceId: number): Promise<{ name: string; deviceId: number }>;
  sessionCount(): Promise<number>;
  setAppData(value: string): Promise<void>;
  close(): Promise<void>;
  destroy(): Promise<void>;
}

export interface OpenStoreOptions {
  storeName: string;
  address: { name: string; deviceId: number };
  identityKeyPair?: Uint8Array;
  lockTimeoutMs: number;
}

/** The messaging API, already bound to the workspace. */
export interface MessagingPort {
  registerDevice(body: RegisterDeviceRequest): Promise<RegisterDeviceResponse>;
  listDevices(): Promise<ListDevicesResponse>;
  revokeDevice(deviceId: string): Promise<unknown>;
  getPreKeyCount(deviceId: string): Promise<PreKeyCountResponse>;
  replenishPreKeys(deviceId: string, body: ReplenishPreKeysRequest): Promise<ReplenishPreKeysResponse>;
}

export type TakeoverMessage = { type: "takeover"; from: string } | { type: "released"; to: string };

/** A channel to this store's other tabs (a BroadcastChannel in the browser). */
export interface TabChannel {
  post(message: TakeoverMessage): void;
  subscribe(listener: (message: TakeoverMessage) => void): () => void;
  close(): void;
}

export interface DeviceSessionDeps<C extends CryptoPort = CryptoPort> {
  orgId: string;
  userId: string;
  openStore(options: OpenStoreOptions): Promise<C>;
  api: MessagingPort;
  /** "Chrome on macOS". */
  deviceName(): string;
  /** False where IndexedDB is missing or refuses to open (some private windows). */
  storageAvailable(): Promise<boolean>;
  now(): number;
  channel?: TabChannel | undefined;
  /** Names this tab on the channel. */
  tabId?: string | undefined;
  /** How long "Use here" waits for the other tab to let go. Default 1500 ms. */
  takeoverWaitMs?: number | undefined;
  /** How long opening waits for a lock another tab holds. Default 1500 ms. */
  lockTimeoutMs?: number | undefined;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type StartingStep = "opening" | "checking" | "generating" | "registering";

export type DeviceState =
  /** Not started, or working: nothing for the member to decide. */
  | { status: "starting"; step: StartingStep }
  /** This browser cannot store keys (IndexedDB unavailable). */
  | { status: "no_storage" }
  /** Another tab holds the store. `displaced`: this tab had it and gave it up. */
  | { status: "locked"; displaced: boolean }
  /** The member already has a device elsewhere, with a different identity. */
  | { status: "identity_mismatch" }
  /** This browser was a device; the server no longer knows it. */
  | { status: "revoked" }
  /** The member holds the most devices a workspace allows. */
  | { status: "device_limit" }
  | { status: "error"; code: string; message: string }
  /** Keys deleted here and the device revoked: the app signs the account out. */
  | { status: "signed_out" }
  | {
      status: "ready";
      device: DeviceRecord;
      /** The first-run notice has not been dismissed yet. */
      firstRun: boolean;
      persisted: boolean;
      /** The public identity key, base64: what the device list marks as "this one". */
      identityKey: string;
      libsignal: string;
    };

export interface TopUpResult {
  uploaded: { oneTime: number; kyberOneTime: number };
  rotatedSignedPreKey: boolean;
}

/** The stable code of a thrown error: an API error's or a crypto error's. */
export function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && code) return code;
  }
  return "unknown";
}

function errorStatus(error: unknown): number {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return 0;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : t("deviceSession.somethingWentWrong");
}

/** The request was understood and the device (or route) is not there. */
function isGone(error: unknown): boolean {
  return errorStatus(error) === 404 || errorCode(error) === "not_found";
}

const signed = (key: SignedKeyOut): SignedPreKey & KyberPreKey => ({
  keyId: key.keyId,
  publicKey: toBase64(key.publicKey),
  signature: toBase64(key.signature),
});

const oneTime = (key: PublicKeyOut): OneTimePreKey => ({ keyId: key.keyId, publicKey: toBase64(key.publicKey) });

function randomTabId(): string {
  return `tab-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

export class DeviceSession<C extends CryptoPort = CryptoPort> {
  private current: DeviceState = { status: "starting", step: "opening" };
  private readonly listeners = new Set<() => void>();
  private crypto: C | null = null;
  /** The record as last written to the store; `undefined` until a store is open. */
  private record: DeviceRecord | null | undefined;
  /** Bumped by every action that restarts the flow: stale continuations stop. */
  private generation = 0;
  private readonly tabId: string;
  private unsubscribe: (() => void) | null = null;
  private released: (() => void) | null = null;
  private topUp: Promise<TopUpResult | null> | null = null;
  private topUpAgain = false;
  private disposed = false;

  constructor(private readonly deps: DeviceSessionDeps<C>) {
    this.tabId = deps.tabId ?? randomTabId();
    if (deps.channel) this.unsubscribe = deps.channel.subscribe((message) => void this.onTabMessage(message));
  }

  // -- observation ----------------------------------------------------------

  get state(): DeviceState {
    return this.current;
  }

  /**
   * The open crypto store, while this tab holds it: what messaging encrypts
   * and decrypts with (UP3). Null in every state but a held store.
   */
  get store(): C | null {
    return this.crypto;
  }

  /**
   * The server said this device is revoked (the socket closed with 4002, or
   * a device route answered 404 while ready): show the revoked screen.
   */
  markRevoked(): void {
    if (this.current.status !== "ready" || !this.crypto) return;
    ++this.generation;
    this.set({ status: "revoked" });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(state: DeviceState): void {
    this.current = state;
    for (const listener of [...this.listeners]) listener();
  }

  private fail(error: unknown): void {
    this.set({ status: "error", code: errorCode(error), message: errorMessage(error) });
  }

  // -- the flow -------------------------------------------------------------

  /** Open the store and bring this browser to `ready`, or to a state that says why not. */
  async start(): Promise<void> {
    if (this.disposed) return;
    const run = ++this.generation;
    this.set({ status: "starting", step: "opening" });

    if (!this.crypto) {
      let available = false;
      try {
        available = await this.deps.storageAvailable();
      } catch {
        available = false;
      }
      if (run !== this.generation) return;
      if (!available) return this.set({ status: "no_storage" });

      let crypto: C;
      try {
        crypto = await this.deps.openStore({
          storeName: cryptoStoreName(this.deps.orgId, this.deps.userId),
          // Provisional: the server assigns the device number at registration.
          address: { name: this.deps.userId, deviceId: 1 },
          lockTimeoutMs: this.deps.lockTimeoutMs ?? 1500,
        });
      } catch (error) {
        if (run !== this.generation) return;
        const code = errorCode(error);
        if (code === "store_locked") return this.set({ status: "locked", displaced: false });
        if (code === "storage_unavailable") return this.set({ status: "no_storage" });
        return this.fail(error);
      }
      if (run !== this.generation || this.disposed) {
        await crypto.close().catch(() => undefined);
        return;
      }
      this.crypto = crypto;
      this.record = parseDeviceRecord(crypto.info.appData, this.deps);
    }
    await this.resume(run);
  }

  /** Opened without the server's word (no network): `confirm` asks when it can. */
  private unconfirmed = false;

  /**
   * Ask the server what could not be asked when this browser opened offline:
   * is it still one of the member's devices? Quiet unless the answer is no.
   */
  async confirm(): Promise<void> {
    if (!this.unconfirmed || this.disposed || this.state.status !== "ready") return;
    const record = this.record;
    if (!record) return;
    let devices: PublicDevice[];
    try {
      devices = (await this.deps.api.listDevices()).devices.filter((device) => !device.revokedAt);
    } catch {
      return; // Still not reachable: the next time, then.
    }
    if (this.disposed || this.state.status !== "ready") return;
    this.unconfirmed = false;
    if (!devices.some((device) => device.id === record.deviceId)) this.set({ status: "revoked" });
  }

  /** With the store open: is this browser a device the server knows? */
  private async resume(run: number): Promise<void> {
    const crypto = this.crypto;
    if (!crypto) return;
    this.set({ status: "starting", step: "checking" });

    let devices: PublicDevice[];
    try {
      devices = (await this.deps.api.listDevices()).devices.filter((device) => !device.revokedAt);
    } catch (error) {
      if (run !== this.generation) return;
      // up-flow FL-6: with no network, a browser that already is a device opens as one. The server
      // is asked again once it can be reached (`confirm`), and a socket it refuses says so sooner.
      if (this.record && errorStatus(error) === 0) {
        this.unconfirmed = true;
        return this.ready(this.record);
      }
      return this.fail(error);
    }
    if (run !== this.generation) return;

    const record = this.record ?? null;
    if (record) {
      if (devices.some((device) => device.id === record.deviceId)) return this.ready(record);
      return this.set({ status: "revoked" });
    }

    const identityKey = toBase64(crypto.info.identityKey);
    // A registration whose answer never reached this browser (the tab closed
    // in between): the device is on the server, the keys it was registered
    // with are in the store. Only this store can hold that identity key and
    // registration id, so take the device instead of registering a second.
    const mine = devices.find(
      (device) => device.identityKey === identityKey && device.registrationId === crypto.info.registrationId,
    );
    if (mine) {
      try {
        await this.adopt(mine, Date.parse(mine.createdAt) || this.deps.now());
      } catch (error) {
        if (run === this.generation) this.fail(error);
      }
      return;
    }
    // Known before any key is generated: registering would be refused.
    if (devices.some((device) => device.identityKey !== identityKey)) {
      return this.set({ status: "identity_mismatch" });
    }
    await this.register(run, false);
  }

  private async register(run: number, replaceIdentity: boolean, skipFirstRunNotice = false): Promise<void> {
    const crypto = this.crypto;
    if (!crypto) return;
    this.set({ status: "starting", step: "generating" });
    let body: RegisterDeviceRequest;
    let signedPreKeyAt: number;
    try {
      const signedPreKey = await crypto.generateSignedPreKey();
      const [lastResort] = await crypto.generateKyberPreKeys(1, { lastResort: true });
      const preKeys = await crypto.generatePreKeys(ONE_TIME_PREKEY_TARGET);
      const kyberPreKeys = await crypto.generateKyberPreKeys(ONE_TIME_PREKEY_TARGET);
      if (!lastResort) throw new Error("The crypto store returned no last-resort key.");
      signedPreKeyAt = this.deps.now();
      body = {
        registrationId: crypto.info.registrationId,
        identityKey: toBase64(crypto.info.identityKey),
        name: this.deps.deviceName(),
        signedPreKey: signed(signedPreKey),
        kyberLastResortPreKey: signed(lastResort),
        oneTimePreKeys: preKeys.map(oneTime),
        kyberOneTimePreKeys: kyberPreKeys.map(signed),
        ...(replaceIdentity ? { replaceIdentity: true } : {}),
      };
    } catch (error) {
      if (run === this.generation) this.fail(error);
      return;
    }
    if (run !== this.generation) return;

    this.set({ status: "starting", step: "registering" });
    let response: RegisterDeviceResponse;
    try {
      response = await this.deps.api.registerDevice(body);
    } catch (error) {
      if (run !== this.generation) return;
      const code = errorCode(error);
      if (code === "identity_key_mismatch") return this.set({ status: "identity_mismatch" });
      if (code === "device_limit_reached") return this.set({ status: "device_limit" });
      return this.fail(error);
    }
    try {
      await this.adopt(response.device, signedPreKeyAt, skipFirstRunNotice);
    } catch (error) {
      if (run === this.generation) this.fail(error);
    }
  }

  /** Record a device the server holds as this browser's own. */
  private async adopt(device: PublicDevice, signedPreKeyAt: number, skipFirstRunNotice = false): Promise<void> {
    const crypto = this.crypto;
    if (!crypto) return;
    const deviceNumber = deviceNumberOf(device as { deviceNumber?: unknown });
    await crypto.setLocalDeviceId(deviceNumber);
    const record: DeviceRecord = {
      v: DEVICE_RECORD_VERSION,
      orgId: this.deps.orgId,
      userId: this.deps.userId,
      deviceId: device.id,
      deviceNumber,
      registeredAt: device.createdAt,
      signedPreKeyAt,
      noticeSeenAt: skipFirstRunNotice ? this.deps.now() : null,
    };
    await this.writeRecord(record);
    this.ready(record);
  }

  private async writeRecord(record: DeviceRecord | null): Promise<void> {
    const crypto = this.crypto;
    if (!crypto) throw new Error("The crypto store is not open.");
    await crypto.setAppData(record ? serializeDeviceRecord(record) : "");
    this.record = record;
  }

  private ready(record: DeviceRecord): void {
    const crypto = this.crypto;
    if (!crypto) return;
    this.set({
      status: "ready",
      device: record,
      firstRun: record.noticeSeenAt === null,
      persisted: crypto.persisted,
      identityKey: toBase64(crypto.info.identityKey),
      libsignal: crypto.info.libsignal,
    });
    void this.maintainPreKeys();
  }

  // -- the member's decisions ------------------------------------------------

  /** Try again from `error`. */
  retry(): Promise<void> {
    return this.start();
  }

  /**
   * From `identity_mismatch`: register this browser anyway. The server revokes
   * the member's other devices in this workspace; what they hold becomes
   * unreadable there. The caller has confirmed that with the member.
   */
  async startOver(): Promise<void> {
    if (!this.crypto) return this.start();
    const run = ++this.generation;
    await this.register(run, true);
  }

  /**
   * From `identity_mismatch`: replace the provisional local store with one
   * initialized from the primary device's identity key pair (UP4), then
   * register this browser alongside the existing devices.
   */
  async linkWithIdentity(identityKeyPair: Uint8Array): Promise<void> {
    const run = ++this.generation;
    this.set({ status: "starting", step: "opening" });
    if (this.crypto) {
      await this.crypto.destroy().catch(() => undefined);
      this.crypto = null;
      this.record = undefined;
    }
    let crypto: C;
    try {
      crypto = await this.deps.openStore({
        storeName: cryptoStoreName(this.deps.orgId, this.deps.userId),
        address: { name: this.deps.userId, deviceId: 1 },
        identityKeyPair,
        lockTimeoutMs: this.deps.lockTimeoutMs ?? 1500,
      });
    } catch (error) {
      if (run === this.generation) this.fail(error);
      return;
    }
    if (run !== this.generation) {
      await crypto.close().catch(() => undefined);
      return;
    }
    this.crypto = crypto;
    await this.register(run, false, true);
  }

  /**
   * From `revoked`: make this browser a device again. With no sessions the
   * identity is kept, so nobody's safety number changes. With sessions it
   * cannot be: they are bound to the old device number, so the store is
   * wiped and the browser starts as a new device.
   */
  async registerAgain(): Promise<void> {
    const crypto = this.crypto;
    if (!crypto) return this.start();
    const run = ++this.generation;
    this.set({ status: "starting", step: "checking" });
    try {
      if ((await crypto.sessionCount()) > 0) {
        await crypto.destroy();
        this.crypto = null;
        this.record = undefined;
        return await this.start();
      }
      await this.writeRecord(null);
    } catch (error) {
      if (run === this.generation) this.fail(error);
      return;
    }
    await this.resume(run);
  }

  /** From `locked`: ask the tab that holds the store to let go, then open here. */
  async useHere(): Promise<void> {
    const channel = this.deps.channel;
    this.set({ status: "starting", step: "opening" });
    if (channel) {
      const released = new Promise<void>((resolve) => {
        this.released = resolve;
      });
      channel.post({ type: "takeover", from: this.tabId });
      await Promise.race([released, wait(this.deps.takeoverWaitMs ?? 1500)]);
      this.released = null;
    }
    await this.start();
  }

  private async onTabMessage(message: TakeoverMessage): Promise<void> {
    if (message.type === "released") {
      if (message.to === this.tabId) this.released?.();
      return;
    }
    if (message.from === this.tabId || !this.crypto) return;
    // Another tab wants the store. Finish nothing new, let go, say so.
    ++this.generation;
    const crypto = this.crypto;
    this.crypto = null;
    this.record = undefined;
    await crypto.close().catch(() => undefined);
    this.set({ status: "locked", displaced: true });
    this.deps.channel?.post({ type: "released", to: message.from });
  }

  /** Dismiss the first-run notice for good. */
  async acknowledgeNotice(): Promise<void> {
    const record = this.record;
    if (!record || this.current.status !== "ready") return;
    const next = { ...record, noticeSeenAt: this.deps.now() };
    try {
      await this.writeRecord(next);
    } catch {
      // Not written: the notice shows again next time, which is the safe side.
    }
    if (this.current.status === "ready") this.set({ ...this.current, device: next, firstRun: false });
  }

  /**
   * Sign this browser out as a device: revoke it on the server, then delete
   * its keys. Irreversible, and with no second device there is no other copy;
   * the caller has confirmed that with the member. Throws, changing nothing
   * here, if the server could not be told.
   */
  /**
   * Forget this browser's keys without telling the server: for after the
   * account was deleted (LN-4), when the server has already dropped the
   * device and would refuse the revocation.
   */
  async discardLocal(): Promise<void> {
    const crypto = this.crypto;
    ++this.generation;
    this.crypto = null;
    this.record = undefined;
    if (crypto) await crypto.destroy();
    this.set({ status: "signed_out" });
  }

  async signOutThisDevice(): Promise<void> {
    const crypto = this.crypto;
    const record = this.record;
    if (record) {
      try {
        await this.deps.api.revokeDevice(record.deviceId);
      } catch (error) {
        if (!isGone(error)) throw error;
      }
    }
    ++this.generation;
    if (crypto) {
      this.crypto = null;
      this.record = undefined;
      await crypto.destroy();
    }
    this.set({ status: "signed_out" });
  }

  // -- prekeys ----------------------------------------------------------------

  /**
   * Keep the server's pool of one-time keys full, and the signed prekey
   * fresh. Runs when the device becomes ready; call it again after decrypting
   * a prekey message (someone has just spent a key). Calls made while one is
   * running are folded into one more run. Resolves with what was uploaded, or
   * null when the device is not ready or the server could not be reached.
   */
  maintainPreKeys(): Promise<TopUpResult | null> {
    if (this.topUp) {
      this.topUpAgain = true;
      return this.topUp;
    }
    const run = (async (): Promise<TopUpResult | null> => {
      let result = await this.topUpOnce();
      while (this.topUpAgain) {
        this.topUpAgain = false;
        const again = await this.topUpOnce();
        result = again ?? result;
      }
      return result;
    })().finally(() => {
      this.topUp = null;
      this.topUpAgain = false;
    });
    this.topUp = run;
    return run;
  }

  /** Resolves once no top-up is running. Starts none. */
  async idle(): Promise<void> {
    while (this.topUp) await this.topUp.catch(() => undefined);
  }

  private async topUpOnce(): Promise<TopUpResult | null> {
    const crypto = this.crypto;
    const record = this.record;
    if (!crypto || !record || this.current.status !== "ready") return null;
    const generation = this.generation;
    try {
      const { prekeys } = await this.deps.api.getPreKeyCount(record.deviceId);
      const plan = planTopUp(prekeys);
      const rotate = signedPreKeyIsStale(record.signedPreKeyAt, this.deps.now());
      const result: TopUpResult = {
        uploaded: { oneTime: plan.oneTime, kyberOneTime: plan.kyberOneTime },
        rotatedSignedPreKey: rotate,
      };
      if (plan.oneTime === 0 && plan.kyberOneTime === 0 && !rotate) return result;
      if (generation !== this.generation) return null;

      const body: ReplenishPreKeysRequest = {};
      if (plan.oneTime > 0) body.oneTimePreKeys = (await crypto.generatePreKeys(plan.oneTime)).map(oneTime);
      if (plan.kyberOneTime > 0) {
        body.kyberOneTimePreKeys = (await crypto.generateKyberPreKeys(plan.kyberOneTime)).map(signed);
      }
      let signedPreKeyAt = record.signedPreKeyAt;
      if (rotate) {
        body.signedPreKey = signed(await crypto.generateSignedPreKey());
        const [lastResort] = await crypto.generateKyberPreKeys(1, { lastResort: true });
        if (lastResort) body.kyberLastResortPreKey = signed(lastResort);
        signedPreKeyAt = this.deps.now();
      }
      await this.deps.api.replenishPreKeys(record.deviceId, body);
      if (rotate && this.record === record) {
        const next = { ...record, signedPreKeyAt };
        await this.writeRecord(next);
        if (this.current.status === "ready") this.set({ ...this.current, device: next });
      }
      return result;
    } catch (error) {
      // The server no longer knows this device: it was revoked while open.
      if (isGone(error) && generation === this.generation && this.record === record) {
        this.set({ status: "revoked" });
      }
      return null;
    }
  }

  // -- end --------------------------------------------------------------------

  /** Stop: release the store (its lock with it) and the tab channel. */
  async dispose(): Promise<void> {
    this.disposed = true;
    ++this.generation;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.deps.channel?.close();
    this.listeners.clear();
    const crypto = this.crypto;
    this.crypto = null;
    if (crypto) await crypto.close().catch(() => undefined);
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
