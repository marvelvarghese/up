/**
 * Runs the mesh as the person asked (up-mesh MS-14). The runtime knows how to
 * join and leave; this decides when, from the stored preference and from
 * whether Up has a connection to the server, and is what the Mesh page in
 * Settings reads and changes.
 *
 * - `always` (the default, as before MS-14): it runs whenever Up is open.
 * - `offline`: it starts once Up has been without a connection for a few
 *   seconds, and stops when the connection is back, after handing the server
 *   what it still held for others.
 * - `off`: the mesh never runs.
 *
 * On an iPhone the page is suspended off screen, so "no connection" is
 * judged only while Up is on screen; the background relay carries on from
 * whatever was running when Up left it.
 */

import type { ConnectionState } from "../mailbox-socket";
import { meshShouldRun, type MeshPreference } from "./mesh-preference";
import type { MeshRuntime, MeshStatus } from "./mesh-runtime";
import type { MeshPermissions, UpMeshPlugin } from "./plugin";

/** A dropped connection usually comes straight back: the mesh waits this long before starting for it. */
export const OFFLINE_GRACE_MS = 4_000;

export interface MeshSnapshot {
  status: MeshStatus;
  preference: MeshPreference;
  /** Up's connection to the server is open. */
  online: boolean;
  /** Devices in reach and whose they are. */
  nearby: Array<{ deviceId: string; userId: string | null }>;
  /** The radios the mesh is running on now (`lan`, `ble`). */
  transports: string[];
  /** Epoch ms; null until this phone has been online once. */
  credentialExpiresAt: number | null;
  packFetchedAt: number | null;
  /** What this phone holds for other people. */
  held: { messages: number; bytes: number };
}

type Runtime = Pick<
  MeshRuntime,
  | "status"
  | "running"
  | "subscribe"
  | "preference"
  | "setPreference"
  | "start"
  | "stop"
  | "refresh"
  | "bridge"
  | "nearbyPeople"
  | "activeTransports"
  | "readiness"
  | "heldForOthers"
>;

export interface MeshControlDeps {
  runtime: Runtime;
  plugin: Pick<UpMeshPlugin, "permissions" | "openSettings">;
  platform: "ios" | "android";
  /** The device says it has no network at all (`navigator.onLine === false`): no point waiting. */
  deviceOffline?: () => boolean;
  graceMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class MeshControl {
  readonly platform: "ios" | "android";
  private online = false;
  /** setConnection has been called at least once. */
  private told = false;
  private stopped = false;
  private graceTimer: unknown = null;
  /** One change at a time: a start never overlaps a stop. */
  private chain: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;

  constructor(private readonly d: MeshControlDeps) {
    this.platform = d.platform;
    this.unsubscribe = d.runtime.subscribe(() => this.notify());
  }

  /** Called when anything the page shows may have changed. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): MeshSnapshot {
    const r = this.d.runtime;
    return {
      status: r.status,
      preference: r.preference(),
      online: this.online,
      nearby: r.nearbyPeople(),
      transports: r.activeTransports(),
      ...r.readiness(),
      held: r.heldForOthers(),
    };
  }

  /** The Mailbox socket's state, every time it changes. */
  setConnection(state: ConnectionState): void {
    const online = state === "open";
    if (this.told && online === this.online) return;
    this.told = true;
    this.online = online;
    this.cancelGrace();
    if (online || this.d.deviceOffline?.()) {
      void this.apply();
      return;
    }
    // Not connected: give the socket a moment to come back before the radios start.
    this.graceTimer = (this.d.setTimer ?? setTimeout)(() => {
      this.graceTimer = null;
      void this.apply();
    }, this.d.graceMs ?? OFFLINE_GRACE_MS);
    this.notify();
  }

  /** The socket is live: fetch what is due, then run or stop as the preference says, then bridge. */
  connected(): Promise<void> {
    this.told = true;
    this.online = true;
    this.cancelGrace();
    return this.enqueue(async () => {
      await this.d.runtime.refresh();
      await this.settle();
      if (this.d.runtime.running) await this.d.runtime.bridge();
    });
  }

  /** Starts or stops the mesh to match the preference and the connection. */
  apply(): Promise<void> {
    return this.enqueue(() => this.settle());
  }

  async setPreference(patch: Partial<MeshPreference>): Promise<void> {
    await this.enqueue(async () => {
      await this.d.runtime.setPreference(patch);
      await this.settle();
    });
  }

  /** "Refresh now": a new credential and offline keys, whatever their age. False if the server could not be reached. */
  async refreshNow(): Promise<boolean> {
    let ok = false;
    await this.enqueue(async () => {
      ok = await this.d.runtime.refresh({ force: true });
      await this.settle();
    });
    return ok;
  }

  /** What the system lets Up use; null if this build's native half cannot say. */
  async permissions(): Promise<MeshPermissions | null> {
    try {
      return (await this.d.plugin.permissions?.()) ?? null;
    } catch {
      return null;
    }
  }

  /** Up's page in the system's settings. False if it could not be opened. */
  async openSystemSettings(): Promise<boolean> {
    try {
      if (!this.d.plugin.openSettings) return false;
      await this.d.plugin.openSettings();
      return true;
    } catch {
      return false;
    }
  }

  /** The provider is going away; it stops the runtime itself. */
  dispose(): void {
    this.stopped = true;
    this.cancelGrace();
    this.unsubscribe();
    this.listeners.clear();
  }

  private async settle(): Promise<void> {
    if (this.stopped) return;
    const r = this.d.runtime;
    // While the socket is being given its moment to come back, the mesh does not start for it.
    const want = meshShouldRun(r.preference(), this.online || this.graceTimer !== null);
    if (want && !r.running) await r.start();
    else if (!want && r.running) {
      // About to leave the mesh: with signal, hand the server what this phone still holds for others.
      if (this.online) await r.bridge({ minAgeMs: 0 }).catch(() => 0);
      await r.stop();
    }
    this.notify();
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.chain.then(work).catch(() => undefined);
    this.chain = next;
    return next;
  }

  private cancelGrace(): void {
    if (this.graceTimer === null) return;
    (this.d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.graceTimer);
    this.graceTimer = null;
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }
}
