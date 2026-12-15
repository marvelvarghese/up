/**
 * One link between two neighbouring phones (design §4).
 *
 * On `peerUp` the side the transport calls the initiator (the BLE central,
 * the TCP client) starts `Noise_XX_25519_ChaChaPoly_SHA256`, with the
 * workspace bound into the prologue:
 *
 *   → e
 *   ← e, ee, s, es   + the responder's mesh credential (encrypted)
 *   → s, se          + the initiator's mesh credential (encrypted)
 *
 * Each side accepts the other only if its credential passes `MeshTrust` and
 * names, as its link key, the static key the handshake has just proven. Then
 * every packet is padded, encrypted for the link and, if it is larger than the
 * radio's MTU, fragmented. Anything that does not decrypt closes the link:
 * transports are reliable and ordered, so a bad frame is an attack or a fault,
 * and the phones simply link again.
 *
 * Inner frames, before fragmentation: `0x01 | handshake message`,
 * `0x02 | Noise ciphertext of a padded packet`.
 */

import type { MeshCredentialClaims } from "@saas/contracts/messaging";
import { meshPrologue } from "./constants";
import { fromUtf8, utf8 } from "./bytes";
import type { CredentialRefusal, MeshTrust, WireCredential } from "./credential";
import type { MeshCrypto, NoiseHandshakeLike, NoiseTransportLike } from "./crypto";
import { Fragmenter, Reassembler } from "./fragment";
import { type MeshPacket, decodePacket, encodePacket, pad, unpad } from "./packet";

const FRAME_HANDSHAKE = 0x01;
const FRAME_DATA = 0x02;

/** A handshake that has not finished in this long is abandoned. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

export type LinkState = "handshaking" | "open" | "closed";

export type LinkCloseReason =
  | CredentialRefusal
  | "handshake_failed"
  | "handshake_timeout"
  | "decrypt_failed"
  | "bad_frame"
  /** The neighbour sent more packets than a phone accepts from one neighbour (MS-11). */
  | "rate_limited"
  | "closed";

export interface LinkIdentity {
  /** This phone's Noise static private key (32 bytes). */
  linkPrivateKey: Uint8Array;
  /** This phone's mesh credential, as the server issued it. */
  credential: WireCredential;
}

export interface LinkOptions {
  initiator: boolean;
  /** Largest chunk the transport carries in one write. */
  mtu: number;
  identity: LinkIdentity;
  trust: MeshTrust;
  crypto: MeshCrypto;
  /** Milliseconds since the epoch. */
  now: () => number;
  send: (chunk: Uint8Array) => void;
  onOpen?: (peer: MeshCredentialClaims) => void;
  onPacket?: (packet: MeshPacket) => void;
  onClose?: (reason: LinkCloseReason) => void;
}

/** Whether a frame of `frameBytes` can cross a link of `mtu` (whole, or in at most 255 fragments). */
function fits(frameBytes: number, mtu: number): boolean {
  return frameBytes + 1 <= mtu || Math.ceil(frameBytes / (mtu - 5)) <= 255;
}

export class MeshLink {
  private state: LinkState = "handshaking";
  private handshake: NoiseHandshakeLike | null;
  private transport: NoiseTransportLike | null = null;
  private readonly fragmenter: Fragmenter;
  private readonly reassembler = new Reassembler();
  private readonly startedAt: number;
  private peerClaims: MeshCredentialClaims | null = null;

  constructor(private readonly o: LinkOptions) {
    this.fragmenter = new Fragmenter(o.mtu);
    this.startedAt = o.now();
    this.handshake = o.crypto.handshake(o.initiator, o.identity.linkPrivateKey, meshPrologue(o.trust.org));
  }

  get currentState(): LinkState {
    return this.state;
  }

  /** The peer's verified credential claims, once the link is open. */
  get peer(): MeshCredentialClaims | null {
    return this.peerClaims;
  }

  /** The initiator sends the first handshake message. */
  start(): void {
    if (!this.o.initiator || this.state !== "handshaking") return;
    this.guard(() => this.sendFrame(FRAME_HANDSHAKE, this.handshake!.writeMessage(new Uint8Array())), "handshake_failed");
  }

  /** A chunk from the transport. */
  receive(chunk: Uint8Array): void {
    if (this.state === "closed") return;
    let frame: Uint8Array | null;
    try {
      frame = this.reassembler.accept(chunk, this.o.now());
    } catch {
      return this.close("bad_frame");
    }
    if (!frame) return;
    if (frame.length < 1) return this.close("bad_frame");
    const body = frame.subarray(1);
    if (frame[0] === FRAME_HANDSHAKE && this.state === "handshaking") return this.onHandshake(body);
    if (frame[0] === FRAME_DATA && this.state === "open") return this.onData(body);
    this.close("bad_frame");
  }

  /**
   * Sends a packet over the open link. Returns false if the link is not open,
   * or if the packet cannot cross it (more than 255 fragments at a tiny MTU).
   */
  sendPacket(packet: MeshPacket): boolean {
    if (this.state !== "open" || !this.transport) return false;
    const padded = pad(encodePacket(packet));
    // Check it fits before encrypting: a Noise nonce spent on a frame never sent would break the link.
    if (!fits(padded.length + 16 + 1, this.o.mtu)) return false;
    this.sendFrame(FRAME_DATA, this.transport.encrypt(padded));
    return true;
  }

  /** Call now and then: abandons a handshake that has stalled. */
  tick(): void {
    if (this.state === "handshaking" && this.o.now() - this.startedAt > HANDSHAKE_TIMEOUT_MS) this.close("handshake_timeout");
  }

  close(reason: LinkCloseReason = "closed"): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.handshake?.free?.();
    this.transport?.free?.();
    this.handshake = null;
    this.transport = null;
    this.o.onClose?.(reason);
  }

  private onHandshake(message: Uint8Array): void {
    const hs = this.handshake!;
    let payload: Uint8Array;
    try {
      payload = hs.readMessage(message);
    } catch {
      return this.close("handshake_failed");
    }
    if (payload.length > 0 && !this.acceptPeer(payload)) return;
    if (!hs.isFinished()) {
      // Responder after message 1, or initiator after message 2: answer with our credential.
      const mine = utf8.encode(JSON.stringify(this.o.identity.credential));
      if (!this.guard(() => this.sendFrame(FRAME_HANDSHAKE, hs.writeMessage(mine)), "handshake_failed")) return;
    }
    if (hs.isFinished()) {
      if (!this.peerClaims) return this.close("handshake_failed");
      if (!this.guard(() => (this.transport = hs.intoTransport()), "handshake_failed")) return;
      this.handshake = null;
      this.state = "open";
      this.o.onOpen?.(this.peerClaims);
    }
  }

  /** Verifies the peer's credential against the key the handshake proved. */
  private acceptPeer(payload: Uint8Array): boolean {
    let credential: WireCredential;
    try {
      credential = JSON.parse(fromUtf8.decode(payload)) as WireCredential;
    } catch {
      this.close("malformed");
      return false;
    }
    const proven = this.handshake!.remoteStatic();
    if (!proven) {
      this.close("handshake_failed");
      return false;
    }
    const check = this.o.trust.verify(credential, Math.floor(this.o.now() / 1000), proven);
    if (!check.ok) {
      this.close(check.reason);
      return false;
    }
    this.peerClaims = check.claims;
    return true;
  }

  private onData(sealed: Uint8Array): void {
    let packet: MeshPacket;
    try {
      packet = decodePacket(unpad(this.transport!.decrypt(sealed)));
    } catch {
      return this.close("decrypt_failed");
    }
    this.o.onPacket?.(packet);
  }

  private sendFrame(type: number, body: Uint8Array): void {
    const frame = new Uint8Array(body.length + 1);
    frame[0] = type;
    frame.set(body, 1);
    for (const chunk of this.fragmenter.split(frame)) this.o.send(chunk);
  }

  private guard(fn: () => unknown, reason: LinkCloseReason): boolean {
    try {
      fn();
      return true;
    } catch {
      this.close(reason);
      return false;
    }
  }
}
