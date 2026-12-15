// SPDX-License-Identifier: AGPL-3.0-only

//! The mesh link (up-mesh MS-5, design §4): `Noise_XX_25519_ChaChaPoly_SHA256`
//! between two neighbouring phones, through the `snow` crate, and the check
//! of the Ed25519-signed mesh credential each side carries in the handshake.
//!
//! JavaScript drives it (`packages/mesh`): it creates a [`NoiseHandshake`],
//! passes the three handshake messages back and forth, and turns the finished
//! handshake into a [`NoiseTransport`] that encrypts every frame of the link.
//! The rules (which credential is acceptable, what the prologue binds) live in
//! `packages/mesh`; this module only does the cryptography.

use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};
use snow::{Builder, HandshakeState, TransportState, params::NoiseParams};
use wasm_bindgen::prelude::*;

const PATTERN: &str = "Noise_XX_25519_ChaChaPoly_SHA256";
/// Noise's own limit on one message.
const MAX_NOISE_MESSAGE: usize = 65535;

fn params() -> NoiseParams {
    PATTERN.parse().expect("a valid Noise pattern")
}

fn js(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// A new X25519 static key pair for the mesh link: 64 bytes, the private key
/// then the public key. The private half never leaves the phone.
#[wasm_bindgen(js_name = noiseGenerateKeyPair)]
pub fn noise_generate_key_pair() -> Result<Vec<u8>, JsError> {
    let pair = Builder::new(params()).generate_keypair().map_err(js)?;
    let mut out = pair.private;
    out.extend_from_slice(&pair.public);
    Ok(out)
}

/// The name of the handshake, for logs and tests.
#[wasm_bindgen(js_name = noisePattern)]
pub fn noise_pattern() -> String {
    PATTERN.to_string()
}

/// Verifies an Ed25519 signature (the mesh credential and the revocation
/// list, both signed by the environment's MESH_SIGNING_KEY). False on any
/// malformed input; never throws.
#[wasm_bindgen(js_name = ed25519Verify)]
pub fn ed25519_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> bool {
    let Ok(key) = <[u8; 32]>::try_from(public_key) else { return false };
    let Ok(sig) = <[u8; 64]>::try_from(signature) else { return false };
    let Ok(key) = VerifyingKey::from_bytes(&key) else { return false };
    key.verify_strict(message, &Signature::from_bytes(&sig)).is_ok()
}

/// A new Ed25519 key pair for signing what a phone sends into the mesh
/// (up-mesh MS-10: the bridge checks it): 64 bytes, the 32-byte seed then the
/// public key. The seed never leaves the phone.
#[wasm_bindgen(js_name = ed25519GenerateKeyPair)]
pub fn ed25519_generate_key_pair() -> Result<Vec<u8>, JsError> {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).map_err(js)?;
    let key = SigningKey::from_bytes(&seed);
    let mut out = seed.to_vec();
    out.extend_from_slice(key.verifying_key().as_bytes());
    Ok(out)
}

/// Signs `message` with the key made from `seed` (Ed25519, RFC 8032).
#[wasm_bindgen(js_name = ed25519Sign)]
pub fn ed25519_sign(seed: &[u8], message: &[u8]) -> Result<Vec<u8>, JsError> {
    let seed = <[u8; 32]>::try_from(seed).map_err(|_| JsError::new("the seed must be 32 bytes"))?;
    Ok(SigningKey::from_bytes(&seed).sign(message).to_bytes().to_vec())
}

/// One side of the XX handshake. The initiator writes first.
#[wasm_bindgen]
pub struct NoiseHandshake {
    state: Option<HandshakeState>,
}

#[wasm_bindgen]
impl NoiseHandshake {
    /// `static_private`: this phone's 32-byte link key. `prologue`: bytes both
    /// sides must agree on (the mesh binds the protocol version and the
    /// workspace), or the handshake fails.
    #[wasm_bindgen(constructor)]
    pub fn new(initiator: bool, static_private: &[u8], prologue: &[u8]) -> Result<NoiseHandshake, JsError> {
        if static_private.len() != 32 {
            return Err(JsError::new("the link key must be 32 bytes"));
        }
        let builder = Builder::new(params()).local_private_key(static_private).map_err(js)?.prologue(prologue).map_err(js)?;
        let state = if initiator { builder.build_initiator() } else { builder.build_responder() }.map_err(js)?;
        Ok(NoiseHandshake { state: Some(state) })
    }

    fn state(&mut self) -> Result<&mut HandshakeState, JsError> {
        self.state.as_mut().ok_or_else(|| JsError::new("the handshake is over"))
    }

    /// The next handshake message, carrying `payload` (encrypted from the
    /// second message on; the mesh sends its credential in messages 2 and 3).
    #[wasm_bindgen(js_name = writeMessage)]
    pub fn write_message(&mut self, payload: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; MAX_NOISE_MESSAGE];
        let n = self.state()?.write_message(payload, &mut out).map_err(js)?;
        out.truncate(n);
        Ok(out)
    }

    /// Reads the peer's handshake message and returns its payload.
    #[wasm_bindgen(js_name = readMessage)]
    pub fn read_message(&mut self, message: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; MAX_NOISE_MESSAGE];
        let n = self.state()?.read_message(message, &mut out).map_err(js)?;
        out.truncate(n);
        Ok(out)
    }

    /// The peer's static public key, once the handshake has proven it.
    #[wasm_bindgen(js_name = remoteStatic)]
    pub fn remote_static(&self) -> Option<Vec<u8>> {
        self.state.as_ref().and_then(|s| s.get_remote_static()).map(<[u8]>::to_vec)
    }

    /// The handshake hash: identical on both sides of one handshake.
    #[wasm_bindgen(js_name = handshakeHash)]
    pub fn handshake_hash(&self) -> Option<Vec<u8>> {
        self.state.as_ref().map(|s| s.get_handshake_hash().to_vec())
    }

    #[wasm_bindgen(js_name = isFinished)]
    pub fn is_finished(&self) -> bool {
        self.state.as_ref().is_some_and(HandshakeState::is_handshake_finished)
    }

    /// Ends the handshake; this object is spent afterwards.
    #[wasm_bindgen(js_name = intoTransport)]
    pub fn into_transport(&mut self) -> Result<NoiseTransport, JsError> {
        let state = self.state.take().ok_or_else(|| JsError::new("the handshake is over"))?;
        if !state.is_handshake_finished() {
            self.state = Some(state);
            return Err(JsError::new("the handshake is not finished"));
        }
        Ok(NoiseTransport { state: state.into_transport_mode().map_err(js)? })
    }
}

/// The encrypted link after the handshake. Messages must be decrypted in the
/// order they were encrypted (the link is a reliable, ordered channel).
#[wasm_bindgen]
pub struct NoiseTransport {
    state: TransportState,
}

#[wasm_bindgen]
impl NoiseTransport {
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; plaintext.len() + 16];
        let n = self.state.write_message(plaintext, &mut out).map_err(js)?;
        out.truncate(n);
        Ok(out)
    }

    pub fn decrypt(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut out = vec![0u8; ciphertext.len()];
        let n = self.state.read_message(ciphertext, &mut out).map_err(js)?;
        out.truncate(n);
        Ok(out)
    }
}
