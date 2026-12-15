/**
 * The mesh's numbers (up-mesh design §6). Every phone in a workspace's mesh
 * must agree on them: the version byte and the prologue keep two versions
 * from linking at all.
 */

export const MESH_VERSION = 1;

/** Bound into every link handshake: a phone links only with the same protocol in the same workspace. */
export function meshPrologue(org: string): Uint8Array {
  return new TextEncoder().encode(`up-mesh/${MESH_VERSION}\u0000${org}`);
}

/** Hops a packet may take. */
export const DEFAULT_TTL = 7;

/** Bytes of a packet id and of a recipient hint. */
export const ID_BYTES = 16;
export const HINT_BYTES = 16;

/** Every packet is padded to one of these sizes before it is encrypted for a link. */
export const PADDING_BUCKETS = [256, 512, 1024, 2048, 4096] as const;
/** The largest packet the mesh carries: the last bucket, less its 2-byte length prefix. */
export const MAX_PACKET_BYTES = 4096 - 2;

export const PacketKind = {
  envelope: 1,
  ack: 2,
  announce: 3,
  packGossip: 4,
} as const;
export type PacketKind = (typeof PacketKind)[keyof typeof PacketKind];

/** A hint of all zeroes: a packet for every member (a group fan-out). */
export const BROADCAST_HINT = new Uint8Array(HINT_BYTES);

/** How long a credential may be "from the future" (phones' clocks disagree). */
export const CLOCK_SKEW_SECONDS = 10 * 60;
