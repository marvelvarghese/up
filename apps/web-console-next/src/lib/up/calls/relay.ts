/**
 * Where a call's media may go (up-calls design §5): the ICE servers
 * messaging-worker hands out, kept for as long as they are safely usable,
 * and the server's clock, which a device needs to tell a call that is
 * ringing now from one that rang an hour ago whatever its own clock says.
 */
import type { CallIceServer, CallRelayCredentialsResponse, CallRelayState } from "@saas/contracts/messaging";

export interface RelayInfo {
  /** "unknown": the route could not be reached at all. */
  relay: CallRelayState | "unknown";
  iceServers: CallIceServer[];
  /** When the relay credential stops working, by this device's clock; null when there is none. */
  expiresAt: number | null;
}

export interface RelaySourceDeps {
  fetch(): Promise<CallRelayCredentialsResponse>;
  now(): number;
}

/** "No relay" is asked again after this long, in case the owner has set a key since. */
const NO_RELAY_CACHE_MS = 5 * 60_000;
/** A failure is asked again almost at once. */
const FAILURE_CACHE_MS = 15_000;

export class RelaySource {
  private cached: { info: RelayInfo; until: number } | null = null;
  private pending: Promise<RelayInfo> | null = null;
  private offset: number | null = null;

  constructor(private readonly deps: RelaySourceDeps) {}

  /** The server's time, as near as this device can tell. Its own clock until the server has been heard from. */
  serverNow(): number {
    return this.deps.now() + (this.offset ?? 0);
  }

  get clockKnown(): boolean {
    return this.offset !== null;
  }

  /**
   * ICE servers for a call starting now. A relay credential is reused only
   * while at least half its life is left, so a call that begins with it has
   * that long before it must be renewed.
   */
  get(): Promise<RelayInfo> {
    const now = this.deps.now();
    if (this.cached && now < this.cached.until) return Promise.resolve(this.cached.info);
    this.pending ??= this.load().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** Ask again now, whatever is kept: a running call renewing its relay credential. */
  renew(): Promise<RelayInfo> {
    this.cached = null;
    return this.get();
  }

  private async load(): Promise<RelayInfo> {
    const asked = this.deps.now();
    try {
      const answer = await this.deps.fetch();
      const now = this.deps.now();
      const serverTime = Date.parse(answer.serverTime);
      // The answer was made somewhere between asking and hearing; the middle is the best guess.
      if (!Number.isNaN(serverTime)) this.offset = Math.round(serverTime - (asked + now) / 2);
      const expires = answer.expiresAt ? Date.parse(answer.expiresAt) : NaN;
      const life = Number.isNaN(expires) || Number.isNaN(serverTime) ? 0 : expires - serverTime;
      const info: RelayInfo = {
        relay: answer.relay,
        iceServers: answer.iceServers,
        expiresAt: answer.relay === "ok" && life > 0 ? now + life : null,
      };
      const keep = answer.relay === "ok" ? life / 2 : answer.relay === "not_configured" ? NO_RELAY_CACHE_MS : FAILURE_CACHE_MS;
      this.cached = { info, until: now + keep };
      return info;
    } catch {
      const info: RelayInfo = { relay: "unknown", iceServers: [], expiresAt: null };
      this.cached = { info, until: this.deps.now() + FAILURE_CACHE_MS };
      return info;
    }
  }
}
