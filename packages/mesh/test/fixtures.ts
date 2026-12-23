// Test fixtures: the real crypto module (packages/crypto/pkg, the committed
// build), and credentials signed exactly as messaging-worker signs them
// (Ed25519 over the ASCII of the base64url payload).
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import type { MeshCredentialClaims, MeshRevocationClaims, MeshSigningKey } from "@saas/contracts/messaging";
import * as glue from "@saas/crypto/pkg/up_crypto.js";
import { bytesToBase64, type CryptoModule, MeshNode, MeshTrust, meshCrypto } from "../src";
import type { SimNetwork } from "../src/testing/sim";

(glue as { initSync: (o: { module: Uint8Array }) => void }).initSync({
  module: readFileSync(new URL("../../crypto/pkg/up_crypto_bg.wasm", import.meta.url)),
});

export const mc = meshCrypto(glue as unknown as CryptoModule);
export const ORG = "org_acme";

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export interface Signer {
  key: MeshSigningKey;
  private: KeyObject;
}

export function newSigner(keyId = "msk_test"): Signer {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url");
  return { key: { keyId, publicKey: bytesToBase64(raw) }, private: pair.privateKey };
}

export function signed(signer: Signer, claims: object): { payload: string; signature: string } {
  const payload = b64url(Buffer.from(JSON.stringify(claims), "utf8"));
  const signature = b64url(sign(null, Buffer.from(payload, "ascii"), signer.private));
  return { payload, signature };
}

export interface Phone {
  name: string;
  device: string;
  linkPrivateKey: Uint8Array;
  linkPublicKey: Uint8Array;
  credential: { payload: string; signature: string };
}

export function phone(
  signer: Signer,
  name: string,
  nowMs: number,
  overrides: Partial<MeshCredentialClaims> = {},
): Phone {
  const keys = mc.generateKeyPair();
  const iat = Math.floor(nowMs / 1000) - 60;
  const claims: MeshCredentialClaims = {
    v: 1,
    org: ORG,
    user: `usr_${name}`,
    device: `dev_${name}`,
    identityKey: bytesToBase64(new Uint8Array(33).fill(5)),
    linkKey: bytesToBase64(keys.publicKey),
    kid: signer.key.keyId,
    iat,
    exp: iat + 14 * 86_400,
    ...overrides,
  };
  return {
    name,
    device: claims.device,
    linkPrivateKey: keys.privateKey,
    linkPublicKey: keys.publicKey,
    credential: signed(signer, claims),
  };
}

export function revocations(signer: Signer, devices: string[], iat: number, org = ORG) {
  const claims: MeshRevocationClaims = { v: 1, org, kid: signer.key.keyId, iat, devices };
  return signed(signer, claims);
}

export interface Joined {
  node: MeshNode;
  trust: MeshTrust;
  received: Array<{ body: Uint8Array; from: string }>;
  closed: string[];
  opened: string[];
}

export async function join(
  net: SimNetwork,
  p: Phone,
  signer: Signer,
  org = ORG,
  options: { clockOffsetMs?: number; peerPacketsPerMinute?: number; relay?: boolean } = {},
): Promise<Joined> {
  const trust = new MeshTrust(org, [signer.key], mc);
  const j: Joined = { node: undefined as unknown as MeshNode, trust, received: [], closed: [], opened: [] };
  j.node = new MeshNode({
    device: p.device,
    identity: { linkPrivateKey: p.linkPrivateKey, credential: p.credential },
    trust,
    crypto: mc,
    transport: net.transport(p.name),
    now: options.clockOffsetMs ? () => net.now() + options.clockOffsetMs! : net.now,
    ...(options.peerPacketsPerMinute ? { peerPacketsPerMinute: options.peerPacketsPerMinute } : {}),
    ...(options.relay === undefined ? {} : { relay: options.relay }),
    onPacket: (packet, from) => j.received.push({ body: packet.body, from: from.device }),
    onPeerOpen: (_peer, claims) => j.opened.push(claims.device),
    onPeerClosed: (_peer, reason) => j.closed.push(reason),
  });
  await j.node.ready();
  net.add(p.name, j.node);
  return j;
}
