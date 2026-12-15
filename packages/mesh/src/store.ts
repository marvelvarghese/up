/**
 * Store-and-forward (design §6): packets this phone holds for phones that are
 * not in range yet. Up to 12 hours and 8 MB; past either, the oldest go
 * first. A packet leaves early when an ack for it passes by.
 */

import { HEADER_BYTES, type MeshPacket } from "./packet";
import { STORE_MAX_AGE_MS, STORE_MAX_BYTES, STORE_MAX_BYTES_PER_PEER } from "./constants";
import { hex } from "./bytes";

interface Held {
  packet: MeshPacket;
  bytes: number;
  storedAt: number;
  /** The neighbour it came from (its device), or null for this phone's own. */
  source: string | null;
}

export interface RelayStoreOptions {
  maxAgeMs?: number;
  maxBytes?: number;
  /** Bytes one neighbour's packets may take (MS-11). Default 2 MB. */
  maxBytesPerSource?: number;
}

export class RelayStore {
  /** Insertion order is age order. */
  private readonly held = new Map<string, Held>();
  private total = 0;
  private readonly bySource = new Map<string, number>();
  private readonly maxAgeMs: number;
  private readonly maxBytes: number;
  private readonly maxBytesPerSource: number;

  constructor(options: RelayStoreOptions = {}) {
    this.maxAgeMs = options.maxAgeMs ?? STORE_MAX_AGE_MS;
    this.maxBytes = options.maxBytes ?? STORE_MAX_BYTES;
    this.maxBytesPerSource = options.maxBytesPerSource ?? STORE_MAX_BYTES_PER_PEER;
  }

  /** `source`: the neighbour it came from; one neighbour cannot fill the store with its own (MS-11). */
  put(packet: MeshPacket, nowMs: number, source: string | null = null): void {
    const key = hex(packet.id);
    if (this.held.has(key)) return;
    const bytes = HEADER_BYTES + packet.body.length;
    if (bytes > this.maxBytes || (source !== null && bytes > this.maxBytesPerSource)) return;
    if (source !== null) {
      // Over its share: its oldest go first, nobody else's.
      while ((this.bySource.get(source) ?? 0) + bytes > this.maxBytesPerSource) {
        const oldest = [...this.held.entries()].find(([, h]) => h.source === source);
        if (!oldest) break;
        this.remove(oldest[0], oldest[1]);
      }
    }
    this.held.set(key, { packet, bytes, storedAt: nowMs, source });
    this.total += bytes;
    if (source !== null) this.bySource.set(source, (this.bySource.get(source) ?? 0) + bytes);
    this.expire(nowMs);
  }

  /** Bytes held that came from one neighbour. */
  bytesFrom(source: string): number {
    return this.bySource.get(source) ?? 0;
  }

  private remove(key: string, h: Held): void {
    this.held.delete(key);
    this.total -= h.bytes;
    if (h.source !== null) {
      const left = (this.bySource.get(h.source) ?? 0) - h.bytes;
      if (left > 0) this.bySource.set(h.source, left);
      else this.bySource.delete(h.source);
    }
  }

  get(id: Uint8Array, nowMs: number): MeshPacket | null {
    this.expire(nowMs);
    return this.held.get(hex(id))?.packet ?? null;
  }

  delete(id: Uint8Array): void {
    const key = hex(id);
    const h = this.held.get(key);
    if (h) this.remove(key, h);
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
      this.remove(key, h);
    }
  }
}
