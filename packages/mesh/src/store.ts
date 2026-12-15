/**
 * Store-and-forward (design §6): packets this phone holds for phones that are
 * not in range yet. Up to 12 hours and 8 MB; past either, the oldest go
 * first. A packet leaves early when an ack for it passes by.
 */

import { HEADER_BYTES, type MeshPacket } from "./packet";
import { STORE_MAX_AGE_MS, STORE_MAX_BYTES } from "./constants";
import { hex } from "./bytes";

interface Held {
  packet: MeshPacket;
  bytes: number;
  storedAt: number;
}

export interface RelayStoreOptions {
  maxAgeMs?: number;
  maxBytes?: number;
}

export class RelayStore {
  /** Insertion order is age order. */
  private readonly held = new Map<string, Held>();
  private total = 0;
  private readonly maxAgeMs: number;
  private readonly maxBytes: number;

  constructor(options: RelayStoreOptions = {}) {
    this.maxAgeMs = options.maxAgeMs ?? STORE_MAX_AGE_MS;
    this.maxBytes = options.maxBytes ?? STORE_MAX_BYTES;
  }

  put(packet: MeshPacket, nowMs: number): void {
    const key = hex(packet.id);
    if (this.held.has(key)) return;
    const bytes = HEADER_BYTES + packet.body.length;
    if (bytes > this.maxBytes) return;
    this.held.set(key, { packet, bytes, storedAt: nowMs });
    this.total += bytes;
    this.expire(nowMs);
  }

  get(id: Uint8Array, nowMs: number): MeshPacket | null {
    this.expire(nowMs);
    return this.held.get(hex(id))?.packet ?? null;
  }

  delete(id: Uint8Array): void {
    const key = hex(id);
    const h = this.held.get(key);
    if (!h) return;
    this.held.delete(key);
    this.total -= h.bytes;
  }

  /** What is held now, oldest first, with when it was stored. */
  entries(nowMs: number): Array<{ packet: MeshPacket; storedAt: number }> {
    this.expire(nowMs);
    return [...this.held.values()].map((h) => ({ packet: h.packet, storedAt: h.storedAt }));
  }

  /** Ids held now, oldest first. */
  ids(nowMs: number): Uint8Array[] {
    this.expire(nowMs);
    return [...this.held.values()].map((h) => h.packet.id);
  }

  get bytes(): number {
    return this.total;
  }

  get size(): number {
    return this.held.size;
  }

  private expire(nowMs: number): void {
    for (const [key, h] of this.held) {
      if (nowMs - h.storedAt <= this.maxAgeMs && this.total <= this.maxBytes) break;
      this.held.delete(key);
      this.total -= h.bytes;
    }
  }
}
