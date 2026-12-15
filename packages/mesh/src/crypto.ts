/**
 * What the mesh needs from packages/crypto (its WebAssembly module): the Noise
 * XX handshake and transport, and Ed25519 verification. An interface, so the
 * mesh does not care which instance of the module it runs on (the page, the
 * crypto worker, or Node in tests).
 */

export interface NoiseHandshakeLike {
  writeMessage(payload: Uint8Array): Uint8Array;
  readMessage(message: Uint8Array): Uint8Array;
  remoteStatic(): Uint8Array | undefined;
  isFinished(): boolean;
  intoTransport(): NoiseTransportLike;
  free?(): void;
}

export interface NoiseTransportLike {
  encrypt(plaintext: Uint8Array): Uint8Array;
  decrypt(ciphertext: Uint8Array): Uint8Array;
  free?(): void;
}

export interface MeshCrypto {
  handshake(initiator: boolean, staticPrivate: Uint8Array, prologue: Uint8Array): NoiseHandshakeLike;
  ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean;
  /** A new link key: 32 bytes private, 32 bytes public. */
  generateKeyPair(): { privateKey: Uint8Array; publicKey: Uint8Array };
  /** A new Ed25519 key for signing what this phone sends into the mesh (MS-10): 32-byte seed, 32-byte public key. */
  generateSignKeyPair(): { seed: Uint8Array; publicKey: Uint8Array };
  ed25519Sign(seed: Uint8Array, message: Uint8Array): Uint8Array;
}

/** The shape of packages/crypto's wasm-bindgen glue that the mesh uses. */
export interface CryptoModule {
  NoiseHandshake: new (initiator: boolean, staticPrivate: Uint8Array, prologue: Uint8Array) => NoiseHandshakeLike;
  ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean;
  noiseGenerateKeyPair(): Uint8Array;
  ed25519GenerateKeyPair(): Uint8Array;
  ed25519Sign(seed: Uint8Array, message: Uint8Array): Uint8Array;
}

export function meshCrypto(module: CryptoModule): MeshCrypto {
  return {
    handshake: (initiator, staticPrivate, prologue) => new module.NoiseHandshake(initiator, staticPrivate, prologue),
    ed25519Verify: (publicKey, message, signature) => module.ed25519Verify(publicKey, message, signature),
    generateKeyPair: () => {
      const both = module.noiseGenerateKeyPair();
      return { privateKey: both.slice(0, 32), publicKey: both.slice(32, 64) };
    },
    generateSignKeyPair: () => {
      const both = module.ed25519GenerateKeyPair();
      return { seed: both.slice(0, 32), publicKey: both.slice(32, 64) };
    },
    ed25519Sign: (seed, message) => module.ed25519Sign(seed, message),
  };
}
