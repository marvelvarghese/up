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
  /** A libsignal envelope for one device (or, with a broadcast hint, a group). */
  envelope: 1,
  /** "Packet <id> reached its device": relays drop their stored copy. Flooded. */
  ack: 2,
  /** Link-local: the ids this phone holds for others, offered to a new neighbour. */
  announce: 3,
  /** A signed revocation list, gossiped (MS-11). */
  packGossip: 4,
  /** Link-local: the ids from an announce this phone has not seen. */
  want: 5,
} as const;
export type PacketKind = (typeof PacketKind)[keyof typeof PacketKind];

/** A hint of all zeroes: a packet for every member (a group fan-out). */
export const BROADCAST_HINT = new Uint8Array(HINT_BYTES);

/** Store-and-forward (design §6): how long, and how much, a phone holds for others. */
export const STORE_MAX_AGE_MS = 12 * 3_600_000;
export const STORE_MAX_BYTES = 8 * 1024 * 1024;

/** MS-11 limits (threat model, mesh section). */
/** Packets one neighbour may send this phone in a minute; past it the link closes. */
export const PEER_PACKETS_PER_MINUTE = 600;
/** Bytes of the relay store one neighbour's packets may fill. */
export const STORE_MAX_BYTES_PER_PEER = 2 * 1024 * 1024;
/** A packet dated further ahead than this (by the sender's clock) is dropped. */
export const MAX_FUTURE_SECONDS = 10 * 60;

/** How long a credential may be "from the future" (phones' clocks disagree). */
export const CLOCK_SKEW_SECONDS = 10 * 60;
