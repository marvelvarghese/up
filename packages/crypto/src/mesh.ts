/**
 * The mesh's primitives from this module (up-mesh MS-6), for the page: Noise
 * XX and Ed25519, in an instance of the WebAssembly module of their own. It is
 * fetched with the same integrity value as the crypto worker's instance and
 * holds no Signal state.
 */
import init, { NoiseHandshake, ed25519Verify, noiseGenerateKeyPair } from "../pkg/up_crypto.js";
import integrity from "../pkg/integrity.json";

export interface MeshPrimitives {
  NoiseHandshake: typeof NoiseHandshake;
  ed25519Verify: typeof ed25519Verify;
  noiseGenerateKeyPair: typeof noiseGenerateKeyPair;
}

let loading: Promise<MeshPrimitives> | null = null;

export function loadMeshPrimitives(wasmUrl?: string): Promise<MeshPrimitives> {
  loading ??= (async () => {
    const url = wasmUrl ?? String(new URL("../pkg/up_crypto_bg.wasm", import.meta.url));
    await init({ module_or_path: fetch(url, { integrity: integrity.wasm }) });
    return { NoiseHandshake, ed25519Verify, noiseGenerateKeyPair };
  })();
  return loading;
}
