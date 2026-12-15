/**
 * The mesh's cryptography in the page (up-mesh MS-6): Noise XX and Ed25519
 * from packages/crypto's WebAssembly module, for packages/mesh.
 */

import { loadMeshPrimitives } from "@saas/crypto/mesh";
import { type CryptoModule, type MeshCrypto, meshCrypto } from "@saas/mesh";

export async function loadMeshCrypto(): Promise<MeshCrypto> {
  return meshCrypto((await loadMeshPrimitives()) as unknown as CryptoModule);
}
