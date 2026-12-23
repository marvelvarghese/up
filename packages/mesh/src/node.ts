/**
 * A phone's place in one workspace's mesh: its links, its seen-packet memory,
 * and what it does with a packet (design §6).
 *
 * The native plugin (MS-6, MS-7) feeds it `peerUp`, `peerDown` and `frame`
 * events and carries the chunks it hands back to `send`. This class holds
 * every rule; the transports hold none (design decision 1).
 *
 * What happens to a packet (MS-8):
 *
 * - seen before → dropped (every phone delivers and relays a packet once);
 * - for this phone → delivered, and an `ack` is flooded back so the phones
 *   holding copies drop them; it goes no further;
 * - for everyone (a group) → delivered, and relayed and stored like the rest;
 * - otherwise, with `ttl > 0` → relayed on every link but the one it came
 *   from, with `ttl − 1`, and held in the store (12 h, 8 MB) for phones not
 *   in range yet.
 *
 * On every new link the two phones swap the ids they hold (`announce`) and
 * ask for the ones they have not seen (`want`), so only missing packets cross.
 */

import type { MeshCredentialClaims } from "@saas/contracts/messaging";
import {
  BROADCAST_HINT,
  DEFAULT_TTL,
  HINT_BYTES,
  ID_BYTES,
  MAX_FUTURE_SECONDS,
  MAX_PACKET_BYTES,
  PEER_PACKETS_PER_MINUTE,
  PacketKind,
  STORE_MAX_AGE_MS,
} from "./constants";
import { concat, equal, hex, randomBytes } from "./bytes";
import type { MeshTrust } from "./credential";
import type { MeshCrypto } from "./crypto";
import { Dedupe } from "./dedupe";
import { matchesAny, myHints, utcDay } from "./hint";
import { type LinkCloseReason, type LinkIdentity, MeshLink } from "./link";
import { HEADER_BYTES, type MeshPacket } from "./packet";
import { RelayStore, type RelayStoreOptions } from "./store";

/** Ids per announce / want packet. */
const IDS_PER_PACKET = Math.floor((MAX_PACKET_BYTES - HEADER_BYTES) / ID_BYTES);

/** What the native plugin does for the mesh: carry bytes to a peer it has a connection with. */
export interface MeshTransport {
  send(peer: string, chunk: Uint8Array): void;
  /** Drop the connection to a peer whose link closed, so the phones can link again. */
  disconnect?(peer: string): void;
}

export interface PeerInfo {
  /** The transport's side of the connection: the BLE central or TCP client starts the handshake. */
  initiator: boolean;
  mtu: number;
}

export interface MeshNodeOptions {
  /** This phone's device id (`dev_…`), as its credential names it. */
  device: string;
  identity: LinkIdentity;
  trust: MeshTrust;
  crypto: MeshCrypto;
  transport: MeshTransport;
  now?: () => number;
  /** A packet for this phone (or for everyone), delivered once. */
  onPacket?: (packet: MeshPacket, from: MeshCredentialClaims) => void;
  onPeerOpen?: (peer: string, claims: MeshCredentialClaims) => void;
  onPeerClosed?: (peer: string, reason: LinkCloseReason) => void;
  /** Store-and-forward limits. Default 12 hours, 8 MB, 2 MB a neighbour. */
  store?: RelayStoreOptions;
  /** Packets one neighbour may send in a minute before its link is closed. Default 600. */
  peerPacketsPerMinute?: number;
  /**
   * Whether this phone relays and holds packets for others (MS-14). Default
   * true. Off, it still sends its own, holds its own for phones not in range,
   * and takes what is addressed to it; nothing else goes onward or is kept.
   */
  relay?: boolean;
}

export class MeshNode {
  private readonly links = new Map<string, MeshLink>();
  private readonly dedupe = new Dedupe();
  /** Ids of packets known to have reached their device. */
  private readonly acked = new Dedupe();
  private readonly store: RelayStore;
  private readonly now: () => number;
  private hints: Uint8Array[] = [];
  /** Packets per neighbour in the current minute. */
  private readonly rate = new Map<string, { windowStart: number; count: number }>();
  private hintsDay = Number.NaN;
  private relaying: boolean;
  /** Ids (hex) of this phone's own packets in the store; the rest it holds for others. */
  private readonly mine = new Set<string>();

  constructor(private readonly o: MeshNodeOptions) {
    this.now = o.now ?? Date.now;
    this.store = new RelayStore(o.store);
    this.relaying = o.relay ?? true;
  }

  /** Whether this phone relays and holds for others (MS-14). */
  get relays(): boolean {
    return this.relaying;
  }

  /** Turns relaying on or off. Off: what it held for others is dropped (other phones still hold their copies). */
  setRelaying(on: boolean): void {
    this.relaying = on;
    if (on) return;
    for (const e of this.store.entries(this.now())) if (!this.mine.has(hex(e.packet.id))) this.store.delete(e.packet.id);
  }

  /** Ends every link (the radios are about to restart, MS-14); the phones link again when they meet. */
  closeLinks(): void {
    for (const link of [...this.links.values()]) link.close("closed");
  }

  /**
   * What this phone holds for other people (not its own waiting packets):
   * how many of them are messages, and the bytes of all of it (MS-14).
   */
  get heldForOthers(): { messages: number; packets: number; bytes: number } {
    const entries = this.store.entries(this.now());
    const held = new Set(entries.map((e) => hex(e.packet.id)));
    for (const id of this.mine) if (!held.has(id)) this.mine.delete(id);
    let messages = 0;
    let packets = 0;
    let bytes = 0;
    for (const e of entries) {
      if (this.mine.has(hex(e.packet.id))) continue;
      packets++;
      bytes += HEADER_BYTES + e.packet.body.length;
      if (e.packet.kind === PacketKind.envelope) messages++;
    }
    return { messages, packets, bytes };
  }

  /** Computes this phone's recipient hints; call before the first packet, and the node keeps them current. */
  async ready(): Promise<void> {
    await this.refreshHints();
  }

  private async refreshHints(): Promise<void> {
    const at = this.now();
    this.hints = await myHints(this.o.trust.org, this.o.device, at);
    this.hintsDay = utcDay(at);
  }

  peerUp(peer: string, info: PeerInfo): void {
    this.links.get(peer)?.close("closed");
    const link = new MeshLink({
      initiator: info.initiator,
      mtu: info.mtu,
      identity: this.o.identity,
      trust: this.o.trust,
      crypto: this.o.crypto,
      now: this.now,
      send: (chunk) => this.o.transport.send(peer, chunk),
      onOpen: (claims) => {
        this.announce(link);
        this.o.onPeerOpen?.(peer, claims);
      },
      onPacket: (packet) => this.onLinkPacket(peer, packet),
      onClose: (reason) => {
        if (this.links.get(peer) !== link) return;
        this.links.delete(peer);
        this.rate.delete(peer);
        this.o.transport.disconnect?.(peer);
        this.o.onPeerClosed?.(peer, reason);
      },
    });
    this.links.set(peer, link);
    link.start();
  }

  peerDown(peer: string): void {
    this.links.get(peer)?.close("closed");
  }

  frame(peer: string, chunk: Uint8Array): void {
    this.links.get(peer)?.receive(chunk);
  }

  /** Call now and then (every few seconds): ends stalled handshakes, keeps hints current. */
  tick(): void {
    for (const link of [...this.links.values()]) link.tick();
    if (utcDay(this.now()) !== this.hintsDay) void this.refreshHints();
  }

  /** Peers with an open, verified link, and who they are. */
  openPeers(): Array<{ peer: string; claims: MeshCredentialClaims }> {
    const out: Array<{ peer: string; claims: MeshCredentialClaims }> = [];
    for (const [peer, link] of this.links) if (link.currentState === "open" && link.peer) out.push({ peer, claims: link.peer });
    return out;
  }

  /** Envelopes held for other phones for at least `minAgeMs` (a bridge hands these to the server). */
  heldEnvelopes(minAgeMs: number): MeshPacket[] {
    const now = this.now();
    return this.store
      .entries(now)
      .filter((e) => e.packet.kind === PacketKind.envelope && now - e.storedAt >= minAgeMs)
      .map((e) => e.packet);
  }

  /**
   * A packet has reached where it was going some other way (the bridge handed
   * it to the server): drop it here, and tell the mesh, as its recipient would.
   */
  acknowledge(id: Uint8Array): void {
    this.store.delete(id);
    this.acked.firstSighting(id, this.now());
    this.flood({ kind: PacketKind.ack, to: BROADCAST_HINT, body: id });
  }

  /**
   * What this phone holds for others, with when each was stored: handed to
   * the iPhone's native relay when the page is about to be suspended (MS-13).
   */
  heldPackets(): Array<{ packet: MeshPacket; storedAt: number }> {
    return this.store.entries(this.now());
  }

  /** A packet the native relay held for others while the page was suspended: hold it here, as seen (MS-13). */
  adoptHeld(packet: MeshPacket, storedAt: number): void {
    const now = this.now();
    if (now - storedAt > STORE_MAX_AGE_MS) return;
    this.dedupe.firstSighting(packet.id, now);
    if (!this.relaying && !this.mine.has(hex(packet.id))) return;
    if (!this.acked.seen(packet.id, now)) this.store.put(packet, Math.min(storedAt, now));
  }

  /**
   * A packet the native relay received for this phone while the page was
   * suspended. True the first time (deliver it), false for one already seen.
   */
  acceptDelivered(packet: MeshPacket): boolean {
    return this.dedupe.firstSighting(packet.id, this.now());
  }

  /** Packets held for others, and their size. */
  get held(): { packets: number; bytes: number } {
    return { packets: this.store.size, bytes: this.store.bytes };
  }

  /** A new packet from this phone, sent on every open link and held for phones not in range. Returns how many links took it. */
  send(input: { kind: PacketKind; to: Uint8Array; body: Uint8Array; id?: Uint8Array; ttl?: number }): { packet: MeshPacket; links: number } {
    const packet: MeshPacket = {
      kind: input.kind,
      id: input.id ?? randomBytes(ID_BYTES),
      ttl: input.ttl ?? DEFAULT_TTL,
      to: input.to,
      created: Math.floor(this.now() / 1000),
      body: input.body,
    };
    if (packet.to.length !== HINT_BYTES) throw new Error("a recipient hint is 16 bytes");
    // Our own packet, echoed back by a neighbour, is never delivered to us.
    this.dedupe.firstSighting(packet.id, this.now());
    let links = 0;
    for (const link of this.links.values()) if (link.sendPacket(packet)) links++;
    if (packet.ttl > 0 && (packet.kind === PacketKind.envelope || packet.kind === PacketKind.packGossip)) {
      this.store.put(packet, this.now());
      this.mine.add(hex(packet.id));
    }
    return { packet, links };
  }

  private onLinkPacket(peer: string, packet: MeshPacket): void {
    const link = this.links.get(peer);
    const from = link?.peer;
    if (!link || !from) return;
    const now = this.now();
    // A neighbour that floods loses its link (MS-11).
    const r = this.rate.get(peer);
    if (!r || now - r.windowStart >= 60_000) this.rate.set(peer, { windowStart: now, count: 1 });
    else if (++r.count > (this.o.peerPacketsPerMinute ?? PEER_PACKETS_PER_MINUTE)) {
      link.close("rate_limited");
      return;
    }
    // No more hops than the mesh allows, and nothing from too far in the future or the past.
    if (packet.ttl > DEFAULT_TTL) packet = { ...packet, ttl: DEFAULT_TTL };
    const ageSeconds = Math.floor(now / 1000) - packet.created;
    if (ageSeconds < -MAX_FUTURE_SECONDS || ageSeconds * 1000 > STORE_MAX_AGE_MS) return;
    switch (packet.kind) {
      case PacketKind.announce: {
        // Link-local: ask for what we have not seen.
        const missing = splitIds(packet.body).filter((id) => !this.dedupe.seen(id, now) && !this.acked.seen(id, now));
        for (const batch of chunks(missing, IDS_PER_PACKET)) link.sendPacket(this.linkLocal(PacketKind.want, concat(...batch)));
        return;
      }
      case PacketKind.want: {
        for (const id of splitIds(packet.body)) {
          const held = this.store.get(id, now);
          if (held) link.sendPacket(held);
        }
        return;
      }
      case PacketKind.ack: {
        if (!this.dedupe.firstSighting(packet.id, now) || packet.body.length !== ID_BYTES) return;
        this.acked.firstSighting(packet.body, now);
        this.store.delete(packet.body);
        if (this.relaying) this.relay(peer, packet);
        return;
      }
      default: {
        if (!this.dedupe.firstSighting(packet.id, now)) return;
        const forMe = matchesAny(packet.to, this.hints);
        const forAll = equal(packet.to, BROADCAST_HINT);
        if (forMe || forAll) this.o.onPacket?.(packet, from);
        if (forMe) {
          // Delivered: tell the phones holding copies, and go no further.
          if (packet.kind === PacketKind.envelope) this.flood({ kind: PacketKind.ack, to: BROADCAST_HINT, body: packet.id });
          return;
        }
        if (!this.relaying || this.acked.seen(packet.id, now)) return;
        const onward = this.relay(peer, packet);
        if (onward) this.store.put(onward, now, from.device);
      }
    }
  }

  /** Sends a packet on to every open link but `except`, one hop spent. Returns the onward packet, or null at TTL 0. */
  private relay(except: string, packet: MeshPacket): MeshPacket | null {
    if (packet.ttl <= 0) return null;
    const onward = { ...packet, ttl: packet.ttl - 1 };
    for (const [peer, link] of this.links) if (peer !== except) link.sendPacket(onward);
    return onward;
  }

  /** A new control packet from this phone, to every link (acks). */
  private flood(input: { kind: PacketKind; to: Uint8Array; body: Uint8Array }): void {
    const packet: MeshPacket = { ...input, id: randomBytes(ID_BYTES), ttl: DEFAULT_TTL, created: Math.floor(this.now() / 1000) };
    this.dedupe.firstSighting(packet.id, this.now());
    for (const link of this.links.values()) link.sendPacket(packet);
  }

  private linkLocal(kind: PacketKind, body: Uint8Array): MeshPacket {
    return { kind, id: randomBytes(ID_BYTES), ttl: 0, to: BROADCAST_HINT, created: Math.floor(this.now() / 1000), body };
  }

  /** Offers a new neighbour the ids this phone holds for others. */
  private announce(link: MeshLink): void {
    const ids = this.store.ids(this.now());
    for (const batch of chunks(ids, IDS_PER_PACKET)) link.sendPacket(this.linkLocal(PacketKind.announce, concat(...batch)));
  }
}

function splitIds(body: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i + ID_BYTES <= body.length; i += ID_BYTES) out.push(body.slice(i, i + ID_BYTES));
  return out;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
