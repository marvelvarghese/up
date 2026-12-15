/**
 * Fragments (design §6): a link frame larger than the radio's MTU is split
 * into numbered pieces and put back together on the other side.
 *
 *   whole:    0x00 | frame
 *   fragment: 0x01 | seq u16 (BE) | index u8 | count u8 | piece
 *
 * BLE writes carry 180–500 bytes; a first libsignal message with its Kyber
 * key is about 2 KB, padded to 2 or 4 KB. Reassembly is per link, bounded in
 * size and in time, so a peer cannot make a phone hold unbounded half-messages.
 */

export const WHOLE = 0x00;
export const FRAGMENT = 0x01;
const FRAGMENT_HEADER = 5;
/** The smallest MTU the mesh works over (BLE's default ATT MTU, less its header). */
export const MIN_MTU = 20;
/** No reassembled frame is larger than this. */
export const MAX_FRAME_BYTES = 8192;

export class FragmentError extends Error {}

export class Fragmenter {
  private seq = 0;

  constructor(private readonly mtu: number) {
    if (!Number.isInteger(mtu) || mtu < MIN_MTU) throw new FragmentError(`the MTU must be at least ${MIN_MTU}`);
  }

  split(frame: Uint8Array): Uint8Array[] {
    if (frame.length > MAX_FRAME_BYTES) throw new FragmentError("frame too large");
    if (frame.length + 1 <= this.mtu) {
      const out = new Uint8Array(frame.length + 1);
      out[0] = WHOLE;
      out.set(frame, 1);
      return [out];
    }
    const pieceSize = this.mtu - FRAGMENT_HEADER;
    const count = Math.ceil(frame.length / pieceSize);
    if (count > 255) throw new FragmentError("frame needs more than 255 fragments at this MTU");
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0xffff;
    const out: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const piece = frame.subarray(i * pieceSize, (i + 1) * pieceSize);
      const f = new Uint8Array(FRAGMENT_HEADER + piece.length);
      f[0] = FRAGMENT;
      f[1] = seq >> 8;
      f[2] = seq & 0xff;
      f[3] = i;
      f[4] = count;
      f.set(piece, FRAGMENT_HEADER);
      out.push(f);
    }
    return out;
  }
}

interface Partial {
  count: number;
  pieces: (Uint8Array | undefined)[];
  received: number;
  bytes: number;
  startedAt: number;
}

export interface ReassemblerOptions {
  /** A half-received frame is dropped after this long. Default 30 s. */
  timeoutMs?: number;
  /** Most frames being reassembled at once on one link. Default 8. */
  maxPending?: number;
}

export class Reassembler {
  private readonly pending = new Map<number, Partial>();
  private readonly timeoutMs: number;
  private readonly maxPending: number;

  constructor(options: ReassemblerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxPending = options.maxPending ?? 8;
  }

  /** A complete frame, or null while pieces are still missing. Throws on a malformed piece. */
  accept(chunk: Uint8Array, nowMs: number): Uint8Array | null {
    this.expire(nowMs);
    if (chunk.length < 1) throw new FragmentError("empty chunk");
    if (chunk[0] === WHOLE) return chunk.slice(1);
    if (chunk[0] !== FRAGMENT || chunk.length <= FRAGMENT_HEADER) throw new FragmentError("bad chunk");
    const seq = (chunk[1]! << 8) | chunk[2]!;
    const index = chunk[3]!;
    const count = chunk[4]!;
    if (count < 2 || index >= count) throw new FragmentError("bad fragment numbering");
    let p = this.pending.get(seq);
    if (!p) {
      if (this.pending.size >= this.maxPending) {
        const oldest = this.pending.keys().next().value as number;
        this.pending.delete(oldest);
      }
      p = { count, pieces: new Array(count), received: 0, bytes: 0, startedAt: nowMs };
      this.pending.set(seq, p);
    }
    if (p.count !== count) throw new FragmentError("fragment count changed");
    if (p.pieces[index]) return null; // a repeat
    const piece = chunk.slice(FRAGMENT_HEADER);
    p.bytes += piece.length;
    if (p.bytes > MAX_FRAME_BYTES) {
      this.pending.delete(seq);
      throw new FragmentError("frame too large");
    }
    p.pieces[index] = piece;
    p.received++;
    if (p.received < p.count) return null;
    this.pending.delete(seq);
    const out = new Uint8Array(p.bytes);
    let at = 0;
    for (const piece of p.pieces) {
      out.set(piece!, at);
      at += piece!.length;
    }
    return out;
  }

  private expire(nowMs: number): void {
    for (const [seq, p] of this.pending) if (nowMs - p.startedAt > this.timeoutMs) this.pending.delete(seq);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
