/**
 * Who may link (design §3, decision 3): a peer whose mesh credential verifies
 * against a signing key from the offline pack, names this workspace, is in
 * date, is not on the latest revocation list, and whose link key is the
 * Noise static key the handshake has just proven.
 */

import type { MeshCredential, MeshCredentialClaims, MeshRevocationClaims, MeshRevocationList, MeshSigningKey } from "@saas/contracts/messaging";
import { CLOCK_SKEW_SECONDS } from "./constants";
import { base64ToBytes, equal, fromUtf8, utf8 } from "./bytes";
import type { MeshCrypto } from "./crypto";

/** What travels over the link: the signed bytes only, never the decoded claims. */
export type WireCredential = Pick<MeshCredential, "payload" | "signature">;

export type CredentialRefusal =
  | "malformed"
  | "unknown_key"
  | "bad_signature"
  | "other_workspace"
  | "expired"
  | "not_yet_valid"
  | "revoked"
  | "link_key_mismatch";

export type CredentialCheck = { ok: true; claims: MeshCredentialClaims } | { ok: false; reason: CredentialRefusal };

/** What a phone trusts offline: from its latest offline pack, updated by gossip. */
export class MeshTrust {
  private revocationIat = -1;
  private revoked = new Set<string>();

  constructor(
    readonly org: string,
    private readonly signingKeys: MeshSigningKey[],
    private readonly crypto: MeshCrypto,
  ) {}

  private key(kid: string): Uint8Array | null {
    const k = this.signingKeys.find((s) => s.keyId === kid);
    return k ? base64ToBytes(k.publicKey) : null;
  }

  /** Checks a signed payload and returns its decoded JSON, or a refusal. */
  private open<T extends { kid: string }>(signed: WireCredential): { ok: true; claims: T } | { ok: false; reason: CredentialRefusal } {
    let claims: T;
    let signature: Uint8Array;
    try {
      if (typeof signed.payload !== "string" || typeof signed.signature !== "string") return { ok: false, reason: "malformed" };
      claims = JSON.parse(fromUtf8.decode(base64ToBytes(signed.payload))) as T;
      signature = base64ToBytes(signed.signature);
    } catch {
      return { ok: false, reason: "malformed" };
    }
    if (!claims || typeof claims !== "object" || typeof claims.kid !== "string") return { ok: false, reason: "malformed" };
    const key = this.key(claims.kid);
    if (!key) return { ok: false, reason: "unknown_key" };
    if (!this.crypto.ed25519Verify(key, utf8.encode(signed.payload), signature)) return { ok: false, reason: "bad_signature" };
    return { ok: true, claims };
  }

  /**
   * Takes a revocation list (from the pack, or gossiped by a peer) if it is
   * genuine, for this workspace, and newer than the one held. Returns whether
   * it was taken.
   */
  acceptRevocations(list: Pick<MeshRevocationList, "payload" | "signature">): boolean {
    const opened = this.open<MeshRevocationClaims>(list);
    if (!opened.ok) return false;
    const c = opened.claims;
    if (c.v !== 1 || c.org !== this.org || !Array.isArray(c.devices) || typeof c.iat !== "number") return false;
    if (c.iat <= this.revocationIat) return false;
    this.revocationIat = c.iat;
    this.revoked = new Set(c.devices.filter((d): d is string => typeof d === "string"));
    return true;
  }

  isRevoked(device: string): boolean {
    return this.revoked.has(device);
  }

  /** Seconds since the epoch of the revocation list held, or -1. */
  get revocationsIssuedAt(): number {
    return this.revocationIat;
  }

  verify(credential: WireCredential, nowSeconds: number, provenLinkKey?: Uint8Array): CredentialCheck {
    const opened = this.open<MeshCredentialClaims>(credential);
    if (!opened.ok) return opened;
    const c = opened.claims;
    if (
      c.v !== 1 ||
      typeof c.org !== "string" ||
      typeof c.device !== "string" ||
      typeof c.user !== "string" ||
      typeof c.linkKey !== "string" ||
      typeof c.identityKey !== "string" ||
      typeof c.iat !== "number" ||
      typeof c.exp !== "number"
    ) {
      return { ok: false, reason: "malformed" };
    }
    if (c.org !== this.org) return { ok: false, reason: "other_workspace" };
    if (c.exp <= nowSeconds) return { ok: false, reason: "expired" };
    if (c.iat > nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: "not_yet_valid" };
    if (this.revoked.has(c.device)) return { ok: false, reason: "revoked" };
    if (provenLinkKey) {
      let linkKey: Uint8Array;
      try {
        linkKey = base64ToBytes(c.linkKey);
      } catch {
        return { ok: false, reason: "malformed" };
      }
      if (!equal(linkKey, provenLinkKey)) return { ok: false, reason: "link_key_mismatch" };
    }
    return { ok: true, claims: c };
  }
}
