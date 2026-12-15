/**
 * The mesh packet (design §6) and its padding.
 *
 *   v u8 | kind u8 | id 16 B | ttl u8 | to 16 B | created u32 (BE, seconds) | body
 *
 * The body is opaque here: for an envelope it is the libsignal ciphertext and
 * the fields an envelope has on the server, encoded by the messenger. Before a
 * packet is encrypted for a link it is padded to a bucket:
 *
 *   len u16 (BE) | packet | zeroes … up to 256 / 512 / 1024 / 2048 / 4096
 */

import { HINT_BYTES, ID_BYTES, MAX_PACKET_BYTES, MESH_VERSION, PADDING_BUCKETS, PacketKind } from "./constants";

export interface MeshPacket {
  kind: PacketKind;
  /** 16 random bytes; the dedupe key on every phone. */
  id: Uint8Array;
  /** Hops left. */
  ttl: number;
  /** Recipient hint (see hint.ts), or all zeroes for everyone. */
  to: Uint8Array;
  /** Seconds since the epoch, by the sender's clock. */
  created: number;
  body: Uint8Array;
}

export const HEADER_BYTES = 1 + 1 + ID_BYTES + 1 + HINT_BYTES + 4;

const KINDS = new Set<number>(Object.values(PacketKind));

export class PacketError extends Error {}

export function encodePacket(p: MeshPacket): Uint8Array {
  if (!KINDS.has(p.kind)) throw new PacketError("unknown packet kind");
  if (p.id.length !== ID_BYTES) throw new PacketError("a packet id is 16 bytes");
  if (p.to.length !== HINT_BYTES) throw new PacketError("a recipient hint is 16 bytes");
  if (!Number.isInteger(p.ttl) || p.ttl < 0 || p.ttl > 255) throw new PacketError("ttl out of range");
  if (!Number.isInteger(p.created) || p.created < 0 || p.created > 0xffffffff) throw new PacketError("created out of range");
  const size = HEADER_BYTES + p.body.length;
  if (size > MAX_PACKET_BYTES) throw new PacketError(`a packet is at most ${MAX_PACKET_BYTES} bytes`);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = MESH_VERSION;
  out[1] = p.kind;
  out.set(p.id, 2);
  out[18] = p.ttl;
  out.set(p.to, 19);
  view.setUint32(35, p.created);
  out.set(p.body, HEADER_BYTES);
  return out;
}

export function decodePacket(bytes: Uint8Array): MeshPacket {
  if (bytes.length < HEADER_BYTES) throw new PacketError("short packet");
  if (bytes[0] !== MESH_VERSION) throw new PacketError("unknown mesh version");
  const kind = bytes[1]!;
  if (!KINDS.has(kind)) throw new PacketError("unknown packet kind");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    kind: kind as PacketKind,
    id: bytes.slice(2, 18),
    ttl: bytes[18]!,
    to: bytes.slice(19, 35),
    created: view.getUint32(35),
    body: bytes.slice(HEADER_BYTES),
  };
}

/** The bucket a packet of `size` bytes is padded to (its 2-byte length prefix included). */
export function bucketFor(size: number): number {
  for (const b of PADDING_BUCKETS) if (size + 2 <= b) return b;
  throw new PacketError(`a packet is at most ${MAX_PACKET_BYTES} bytes`);
}

export function pad(packet: Uint8Array): Uint8Array {
  const out = new Uint8Array(bucketFor(packet.length));
  new DataView(out.buffer).setUint16(0, packet.length);
  out.set(packet, 2);
  return out;
}

export function unpad(padded: Uint8Array): Uint8Array {
  if (!(PADDING_BUCKETS as readonly number[]).includes(padded.length)) throw new PacketError("not a padding bucket");
  const len = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint16(0);
  if (len + 2 > padded.length) throw new PacketError("bad padded length");
  for (let i = 2 + len; i < padded.length; i++) if (padded[i] !== 0) throw new PacketError("padding is not zero");
  return padded.slice(2, 2 + len);
}
