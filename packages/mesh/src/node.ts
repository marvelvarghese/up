/**
 * A phone's place in one workspace's mesh: its links, its seen-packet memory,
 * and what it does with a packet (design §6).
 *
 * The native plugin (MS-6, MS-7) feeds it `peerUp`, `peerDown` and `frame`
 * events and carries the chunks it hands back to `send`. This class holds
 * every rule; the transports hold none (design decision 1).
 *
 * MS-5 delivers packets addressed to this phone and drops repeats. Relaying
 * packets for others and holding them for phones not yet in range is MS-8.
 */

import type { MeshCredentialClaims } from "@saas/contracts/messaging";
import { BROADCAST_HINT, DEFAULT_TTL, HINT_BYTES, ID_BYTES, type PacketKind } from "./constants";
import { equal, randomBytes } from "./bytes";
import type { MeshTrust } from "./credential";
import type { MeshCrypto } from "./crypto";
import { Dedupe } from "./dedupe";
import { matchesAny, myHints, utcDay } from "./hint";
import { type LinkCloseReason, type LinkIdentity, MeshLink } from "./link";
import type { MeshPacket } from "./packet";

/** What the native plugin does for the mesh: carry bytes to a peer it has a connection with. */
export interface MeshTransport {
  send(peer: string, chunk: Uint8Array): void;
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
}

export class MeshNode {
  private readonly links = new Map<string, MeshLink>();
  private readonly dedupe = new Dedupe();
  private readonly now: () => number;
  private hints: Uint8Array[] = [];
  private hintsDay = Number.NaN;

  constructor(private readonly o: MeshNodeOptions) {
    this.now = o.now ?? Date.now;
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
      onOpen: (claims) => this.o.onPeerOpen?.(peer, claims),
      onPacket: (packet) => this.onLinkPacket(peer, packet),
      onClose: (reason) => {
        if (this.links.get(peer) === link) this.links.delete(peer);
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

  /** A new packet from this phone, sent on every open link. Returns how many links took it. */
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
    return { packet, links };
  }

  private onLinkPacket(peer: string, packet: MeshPacket): void {
    if (!this.dedupe.firstSighting(packet.id, this.now())) return;
    const from = this.links.get(peer)?.peer;
    if (!from) return;
    if (equal(packet.to, BROADCAST_HINT) || matchesAny(packet.to, this.hints)) this.o.onPacket?.(packet, from);
  }
}
