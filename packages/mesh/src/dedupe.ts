/**
 * Seen-packet memory (design §6): a packet id is delivered and relayed at most
 * once per phone.
 *
 * Two layers. An exact set of recent ids with their time (the authority for
 * the last `windowMs`), and a pair of rotating Bloom filters behind it that
 * remember older ids cheaply (a false positive drops a packet, never
 * delivers one twice). The exact set is capped; when it is full the oldest
 * ids fall through to the filters.
 */

import { hex } from "./bytes";

// 32 KB per generation, five hashes: at 4 000 ids a fresh packet is wrongly
// taken for a repeat about twice in a million.
const BLOOM_BITS = 1 << 18;
const BLOOM_HASHES = 5;

class Bloom {
  private readonly bits = new Uint8Array(BLOOM_BITS / 8);
  count = 0;

  private positions(id: Uint8Array): number[] {
    // The id is already random: five 3-byte slices of it are five independent hashes.
    const out: number[] = [];
    for (let i = 0; i < BLOOM_HASHES; i++) {
      out.push(((id[i * 3]! << 16) | (id[i * 3 + 1]! << 8) | id[i * 3 + 2]!) % BLOOM_BITS);
    }
    return out;
  }

  add(id: Uint8Array): void {
    for (const p of this.positions(id)) this.bits[p >> 3]! |= 1 << (p & 7);
    this.count++;
  }

  has(id: Uint8Array): boolean {
    return this.positions(id).every((p) => (this.bits[p >> 3]! & (1 << (p & 7))) !== 0);
  }
}

export interface DedupeOptions {
  /** How long an id is remembered exactly. Default 12 hours, the store-and-forward horizon. */
  windowMs?: number;
  /** Most ids remembered exactly. Default 20 000. */
  maxExact?: number;
  /** Ids per Bloom generation before it rotates. Default 4 000. */
  bloomCapacity?: number;
}

export class Dedupe {
  private readonly exact = new Map<string, number>();
  private current = new Bloom();
  private previous = new Bloom();
  private readonly windowMs: number;
  private readonly maxExact: number;
  private readonly bloomCapacity: number;

  constructor(options: DedupeOptions = {}) {
    this.windowMs = options.windowMs ?? 12 * 3_600_000;
    this.maxExact = options.maxExact ?? 20_000;
    this.bloomCapacity = options.bloomCapacity ?? 4_000;
  }

  /** Whether an id has been seen, without recording it. */
  seen(id: Uint8Array, nowMs: number): boolean {
    const at = this.exact.get(hex(id));
    if (at !== undefined && nowMs - at <= this.windowMs) return true;
    return this.current.has(id) || this.previous.has(id);
  }

  /** True the first time an id is seen; false every time after. Records it. */
  firstSighting(id: Uint8Array, nowMs: number): boolean {
    const key = hex(id);
    const at = this.exact.get(key);
    if (at !== undefined && nowMs - at <= this.windowMs) return false;
    if (this.current.has(id) || this.previous.has(id)) return false;
    this.record(key, id, nowMs);
    return true;
  }

  private record(key: string, id: Uint8Array, nowMs: number): void {
    this.exact.delete(key);
    this.exact.set(key, nowMs);
    if (this.current.count >= this.bloomCapacity) {
      this.previous = this.current;
      this.current = new Bloom();
    }
    this.current.add(id);
    while (this.exact.size > this.maxExact) {
      const oldest = this.exact.keys().next().value as string;
      this.exact.delete(oldest);
    }
    for (const [k, t] of this.exact) {
      if (nowMs - t <= this.windowMs) break;
      this.exact.delete(k);
    }
  }

  get size(): number {
    return this.exact.size;
  }
}
