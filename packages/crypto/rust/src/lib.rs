// SPDX-License-Identifier: AGPL-3.0-only

//! The Up crypto core: Signal's `libsignal-protocol` behind a small
//! `wasm-bindgen` surface.
//!
//! One [`CryptoStore`] is one device: an identity, its prekeys, and its
//! sessions and sender keys with other devices. Everything lives in memory;
//! `exportState` and `importState` let JavaScript keep it (see
//! `packages/crypto/src/worker.ts`, which encrypts it into IndexedDB after
//! every call that changes it).
//!
//! Three rules hold the wasm32 build together:
//!
//! - **The clock comes from JavaScript.** `SystemTime::now()` panics on
//!   `wasm32-unknown-unknown`, so every method that needs the time takes
//!   `now_ms` (`Date.now()`), and nothing here calls a libsignal function
//!   that reads the clock itself (`KyberPreKeyRecord::generate` does; the
//!   record is built by hand instead).
//! - **Randomness is `crypto.getRandomValues`**, through getrandom's
//!   `wasm_js` backend.
//! - **libsignal's `async` functions are polled once.** The stores never
//!   wait, so every future is ready on its first poll.

#![deny(unsafe_code)]

mod noise;
mod state;
mod stores;

pub use noise::{NoiseHandshake, NoiseTransport};

use std::future::Future;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, SystemTime};

use libsignal_protocol::{
    CiphertextMessage, CiphertextMessageType, DeviceId, GenericSignedPreKey as _, IdentityKey,
    IdentityKeyPair, IdentityKeyStore as _, KeyPair, KyberPreKeyId, KyberPreKeyRecord, PreKeyId,
    PreKeyRecord, PreKeySignalMessage, ProtocolAddress, PublicKey, SenderKeyDistributionMessage,
    SenderKeyRecord, SessionRecord, SessionUsabilityRequirements, SignalMessage,
    SignalProtocolError, SignedPreKeyId, SignedPreKeyRecord, Timestamp, kem,
};
use prost::Message as _;
use rand::rngs::OsRng;
use rand::{Rng as _, TryRngCore as _};
use uuid::Uuid;
use wasm_bindgen::prelude::*;

use crate::state::{
    AddressedRecord, BaseKeysSeen, KeyedRecord, KyberRecord, STATE_VERSION, SenderKeyEntry,
    StateProto,
};
use crate::stores::{
    IdentityStore, KyberEntry, KyberPreKeys, PreKeys, SenderKeys, Sessions, SignedPreKeys,
    address_key,
};

/// libsignal's prekey ids are 24-bit ("medium") values in Signal's clients.
const MAX_KEY_ID: u32 = 0x00FF_FFFF;
/// Signal's registration ids are 14-bit and non-zero: 1..=16380, the range
/// its clients generate and the one the server accepts
/// (`MESSAGING_LIMITS.maxRegistrationId` in packages/contracts).
const MAX_REGISTRATION_ID: u32 = 16380;
/// The safety number: Signal's parameters (version 2, 5200 hash rounds).
const FINGERPRINT_VERSION: u32 = 2;
const FINGERPRINT_ITERATIONS: u32 = 5200;
/// The application's record kept beside the keys holds identifiers only.
const MAX_APP_DATA_BYTES: usize = 4096;

type SignalResult<T> = std::result::Result<T, SignalProtocolError>;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(message: &str);
}

/// Runs once when the module is instantiated: a Rust panic is otherwise an
/// opaque `unreachable` trap, so print what it said first.
#[wasm_bindgen(start)]
fn start() {
    std::panic::set_hook(Box::new(|info| console_error(&format!("up-crypto: {info}"))));
}

/// Drive a future that cannot wait. Every `await` inside libsignal's session
/// functions lands on one of our in-memory stores, which answer at once.
fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = std::pin::pin!(future);
    let mut context = Context::from_waker(Waker::noop());
    match future.as_mut().poll(&mut context) {
        Poll::Ready(output) => output,
        Poll::Pending => panic!("a store future was pending; the in-memory stores never wait"),
    }
}

fn system_time(now_ms: f64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_millis(now_ms.max(0.0) as u64)
}

fn timestamp(now_ms: f64) -> Timestamp {
    Timestamp::from_epoch_millis(now_ms.max(0.0) as u64)
}

/// An error crosses to JavaScript as `Error("<code>: <detail>")`. The code is
/// stable and is what the TypeScript wrapper branches on.
fn js_error(code: &str, detail: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("{code}: {detail}"))
}

fn signal_error(error: SignalProtocolError) -> JsError {
    let code = match &error {
        SignalProtocolError::UntrustedIdentity(_) => "untrusted_identity",
        SignalProtocolError::SessionNotFound(_) => "session_not_found",
        SignalProtocolError::DuplicatedMessage(_, _) => "duplicate_message",
        SignalProtocolError::InvalidMessage(_, _) => "invalid_message",
        SignalProtocolError::InvalidPreKeyId
        | SignalProtocolError::InvalidSignedPreKeyId
        | SignalProtocolError::InvalidKyberPreKeyId => "unknown_prekey",
        SignalProtocolError::NoSenderKeyState { .. } => "no_sender_key",
        SignalProtocolError::InvalidArgument(_) => "invalid_argument",
        _ => "protocol_error",
    };
    js_error(code, error)
}

fn invalid(detail: impl std::fmt::Display) -> JsError {
    js_error("invalid_argument", detail)
}

fn corrupt(detail: impl std::fmt::Display) -> JsError {
    js_error("corrupt_state", detail)
}

fn device_id(value: u32) -> Result<DeviceId, JsError> {
    u8::try_from(value)
        .ok()
        .and_then(|id| DeviceId::new(id).ok())
        .ok_or_else(|| invalid(format!("device id {value} is outside 1..=127")))
}

fn address(name: &str, device: u32) -> Result<ProtocolAddress, JsError> {
    if name.is_empty() {
        return Err(invalid("an address needs a name"));
    }
    Ok(ProtocolAddress::new(name.to_owned(), device_id(device)?))
}

fn distribution_id(value: &str) -> Result<Uuid, JsError> {
    Uuid::parse_str(value).map_err(|_| invalid("the distribution id is not a UUID"))
}

/// The next id after `id`, staying inside 1..=MAX_KEY_ID.
fn next_key_id(id: u32) -> u32 {
    if id >= MAX_KEY_ID { 1 } else { id + 1 }
}

/// The public half of a one-time EC prekey, as a server stores it.
#[wasm_bindgen(getter_with_clone)]
pub struct PublicPreKey {
    #[wasm_bindgen(js_name = keyId)]
    pub key_id: u32,
    /// 33 bytes: libsignal's type byte (0x05) and the Curve25519 key.
    #[wasm_bindgen(js_name = publicKey)]
    pub public_key: Vec<u8>,
}

/// The public half of a signed EC prekey or a Kyber prekey, with the identity
/// key's signature over `publicKey`.
#[wasm_bindgen(getter_with_clone)]
pub struct SignedPublicPreKey {
    #[wasm_bindgen(js_name = keyId)]
    pub key_id: u32,
    /// EC: 33 bytes. Kyber-1024: 1569 bytes (a type byte and the key).
    #[wasm_bindgen(js_name = publicKey)]
    pub public_key: Vec<u8>,
    pub signature: Vec<u8>,
}

/// One encrypted 1:1 message.
#[wasm_bindgen(getter_with_clone)]
pub struct Ciphertext {
    /// libsignal's `CiphertextMessageType`: 3 is a prekey message (the first
    /// messages of a session, which carry the handshake), 2 a normal one.
    #[wasm_bindgen(js_name = messageType)]
    pub message_type: u8,
    pub body: Vec<u8>,
}

/// A safety number for two identities.
#[wasm_bindgen(getter_with_clone)]
pub struct Fingerprint {
    /// Sixty decimal digits, the same on both sides.
    pub display: String,
    /// The bytes behind the QR code. Each side's are its own; compare with
    /// [`compare_fingerprints`].
    pub scannable: Vec<u8>,
}

/// True when the scannable fingerprint this device computed and the one it
/// scanned from the other device describe the same pair of identities.
#[wasm_bindgen(js_name = compareFingerprints)]
pub fn compare_fingerprints(mine: &[u8], scanned: &[u8]) -> Result<bool, JsError> {
    libsignal_protocol::ScannableFingerprint::deserialize(mine)
        .and_then(|fingerprint| fingerprint.compare(scanned))
        .map_err(|error| js_error("invalid_fingerprint", error))
}

/// The libsignal tag this module was built from.
#[wasm_bindgen(js_name = libsignalVersion)]
pub fn libsignal_version() -> String {
    "v0.109.2".to_owned()
}

/// One device's whole protocol state.
#[wasm_bindgen]
pub struct CryptoStore {
    local: ProtocolAddress,
    identity: IdentityStore,
    sessions: Sessions,
    pre_keys: PreKeys,
    signed_pre_keys: SignedPreKeys,
    kyber_pre_keys: KyberPreKeys,
    sender_keys: SenderKeys,
    next_pre_key_id: u32,
    next_signed_pre_key_id: u32,
    next_kyber_pre_key_id: u32,
    app_data: String,
}

#[wasm_bindgen]
impl CryptoStore {
    /// A new device: a fresh identity key pair and registration id.
    ///
    /// `name` is whatever names the account (a user id); `deviceId` is
    /// 1..=127. Together they are this device's protocol address.
    pub fn create(name: &str, device: u32) -> Result<CryptoStore, JsError> {
        let local = address(name, device)?;
        let mut rng = OsRng.unwrap_err();
        let key_pair = IdentityKeyPair::generate(&mut rng);
        Self::new_with_pair(local, key_pair, &mut rng)
    }

    /// A linked device (UP4): a fresh store and registration id carrying an
    /// existing account identity key pair (`exportIdentityKeyPair`'s bytes).
    #[wasm_bindgen(js_name = createWithIdentity)]
    pub fn create_with_identity(
        name: &str,
        device: u32,
        identity_key_pair: &[u8],
    ) -> Result<CryptoStore, JsError> {
        let local = address(name, device)?;
        let key_pair = IdentityKeyPair::try_from(identity_key_pair).map_err(invalid)?;
        let mut rng = OsRng.unwrap_err();
        Self::new_with_pair(local, key_pair, &mut rng)
    }

    fn new_with_pair(
        local: ProtocolAddress,
        key_pair: IdentityKeyPair,
        rng: &mut impl rand::Rng,
    ) -> Result<CryptoStore, JsError> {
        let registration_id = rng.random_range(1..=MAX_REGISTRATION_ID);
        Ok(CryptoStore {
            local,
            identity: IdentityStore {
                key_pair,
                registration_id,
                known: Default::default(),
            },
            sessions: Sessions::default(),
            pre_keys: PreKeys::default(),
            signed_pre_keys: SignedPreKeys::default(),
            kyber_pre_keys: KyberPreKeys::default(),
            sender_keys: SenderKeys::default(),
            next_pre_key_id: rng.random_range(1..=MAX_KEY_ID),
            next_signed_pre_key_id: rng.random_range(1..=MAX_KEY_ID),
            next_kyber_pre_key_id: rng.random_range(1..=MAX_KEY_ID),
            app_data: String::new(),
        })
    }

    /// The serialized identity key pair (public + private) for linking a
    /// second device (UP4). Callers must wrap it to the linking device's
    /// ephemeral key before it ever leaves the browser.
    #[wasm_bindgen(js_name = exportIdentityKeyPair)]
    pub fn export_identity_key_pair(&self) -> Vec<u8> {
        self.identity.key_pair.serialize().into_vec()
    }

    /// Rebuild a store from `exportState`'s bytes.
    #[wasm_bindgen(js_name = importState)]
    pub fn import_state(bytes: &[u8]) -> Result<CryptoStore, JsError> {
        let state = StateProto::decode(bytes).map_err(corrupt)?;
        if state.version != STATE_VERSION {
            return Err(corrupt(format!(
                "state version {} is not {STATE_VERSION}",
                state.version
            )));
        }
        let local = address(&state.local_name, state.local_device_id).map_err(|_| {
            corrupt("the stored local address is not valid")
        })?;
        let key_pair = IdentityKeyPair::try_from(state.identity_key_pair.as_slice())
            .map_err(corrupt)?;

        let mut store = CryptoStore {
            local,
            identity: IdentityStore {
                key_pair,
                registration_id: state.registration_id,
                known: Default::default(),
            },
            sessions: Sessions::default(),
            pre_keys: PreKeys::default(),
            signed_pre_keys: SignedPreKeys::default(),
            kyber_pre_keys: KyberPreKeys::default(),
            sender_keys: SenderKeys::default(),
            next_pre_key_id: state.next_pre_key_id,
            next_signed_pre_key_id: state.next_signed_pre_key_id,
            next_kyber_pre_key_id: state.next_kyber_pre_key_id,
            app_data: state.app_data,
        };
        for entry in state.identities {
            store.identity.known.insert(
                (entry.name, entry.device_id),
                IdentityKey::decode(&entry.record).map_err(corrupt)?,
            );
        }
        for entry in state.sessions {
            store.sessions.records.insert(
                (entry.name, entry.device_id),
                SessionRecord::deserialize(&entry.record).map_err(corrupt)?,
            );
        }
        for entry in state.pre_keys {
            store.pre_keys.records.insert(
                entry.id,
                PreKeyRecord::deserialize(&entry.record).map_err(corrupt)?,
            );
        }
        for entry in state.signed_pre_keys {
            store.signed_pre_keys.records.insert(
                entry.id,
                SignedPreKeyRecord::deserialize(&entry.record).map_err(corrupt)?,
            );
        }
        for entry in state.kyber_pre_keys {
            store.kyber_pre_keys.records.insert(
                entry.id,
                KyberEntry {
                    record: KyberPreKeyRecord::deserialize(&entry.record).map_err(corrupt)?,
                    last_resort: entry.last_resort,
                },
            );
        }
        for entry in state.kyber_base_keys_seen {
            store.kyber_pre_keys.base_keys_seen.insert(
                (entry.kyber_pre_key_id, entry.signed_pre_key_id),
                entry.base_keys,
            );
        }
        for entry in state.sender_keys {
            let id = Uuid::from_slice(&entry.distribution_id).map_err(corrupt)?;
            store.sender_keys.records.insert(
                ((entry.name, entry.device_id), id),
                SenderKeyRecord::deserialize(&entry.record).map_err(corrupt)?,
            );
        }
        Ok(store)
    }

    /// Every record this device holds, private keys included, as bytes for
    /// `importState`. The caller encrypts them before they touch disk.
    #[wasm_bindgen(js_name = exportState)]
    pub fn export_state(&self) -> Result<Vec<u8>, JsError> {
        self.to_proto()
            .map(|state| state.encode_to_vec())
            .map_err(signal_error)
    }

    /// The account name half of this device's address.
    #[wasm_bindgen(getter)]
    pub fn name(&self) -> String {
        self.local.name().to_owned()
    }

    #[wasm_bindgen(getter, js_name = deviceId)]
    pub fn device_id(&self) -> u32 {
        self.local.device_id().into()
    }

    /// Give this device the number its server assigned at registration.
    ///
    /// A store is created before the server has seen it, so it starts with a
    /// provisional device id. The number is part of the address every session
    /// and sender key is bound to, so it can change only while there are
    /// none: afterwards this fails with `invalid_argument`. Setting the id it
    /// already has always succeeds.
    #[wasm_bindgen(js_name = setLocalDeviceId)]
    pub fn set_local_device_id(&mut self, device: u32) -> Result<(), JsError> {
        let id = device_id(device)?;
        if id == self.local.device_id() {
            return Ok(());
        }
        if !self.sessions.records.is_empty() || !self.sender_keys.records.is_empty() {
            return Err(invalid(
                "the device id cannot change once a session or a sender key exists",
            ));
        }
        self.local = ProtocolAddress::new(self.local.name().to_owned(), id);
        Ok(())
    }

    #[wasm_bindgen(getter, js_name = registrationId)]
    pub fn registration_id(&self) -> u32 {
        self.identity.registration_id
    }

    /// Sessions this device holds with other devices.
    #[wasm_bindgen(js_name = sessionCount)]
    pub fn session_count(&self) -> u32 {
        self.sessions.records.len() as u32
    }

    /// The application's own record, exported and imported with the keys.
    /// Opaque here; empty until `setAppData` is called.
    #[wasm_bindgen(getter, js_name = appData)]
    pub fn app_data(&self) -> String {
        self.app_data.clone()
    }

    /// Replace the application's record. At most 4096 bytes: it is for a few
    /// identifiers, not for messages.
    #[wasm_bindgen(js_name = setAppData)]
    pub fn set_app_data(&mut self, value: &str) -> Result<(), JsError> {
        if value.len() > MAX_APP_DATA_BYTES {
            return Err(invalid(format!(
                "app data is {} bytes; the limit is {MAX_APP_DATA_BYTES}",
                value.len()
            )));
        }
        self.app_data = value.to_owned();
        Ok(())
    }

    /// The public identity key: 33 bytes, what a server stores and a bundle
    /// carries.
    #[wasm_bindgen(getter, js_name = identityKey)]
    pub fn identity_key(&self) -> Vec<u8> {
        self.identity.key_pair.identity_key().serialize().into_vec()
    }

    /// Generate and keep a signed EC prekey; returns its public half.
    #[wasm_bindgen(js_name = generateSignedPreKey)]
    pub fn generate_signed_pre_key(&mut self, now_ms: f64) -> Result<SignedPublicPreKey, JsError> {
        let mut rng = OsRng.unwrap_err();
        let id = self.next_signed_pre_key_id;
        let key_pair = KeyPair::generate(&mut rng);
        let public_key = key_pair.public_key.serialize().into_vec();
        let signature = self
            .identity
            .key_pair
            .private_key()
            .calculate_signature(&public_key, &mut rng)
            .map_err(|error| signal_error(error.into()))?
            .into_vec();
        let record = SignedPreKeyRecord::new(id.into(), timestamp(now_ms), &key_pair, &signature);
        self.signed_pre_keys.records.insert(id, record);
        self.next_signed_pre_key_id = next_key_id(id);
        Ok(SignedPublicPreKey {
            key_id: id,
            public_key,
            signature,
        })
    }

    /// Generate and keep `count` Kyber-1024 prekeys; returns their public
    /// halves. A last-resort key survives being used; a one-time key is
    /// deleted by the session that consumes it.
    #[wasm_bindgen(js_name = generateKyberPreKeys)]
    pub fn generate_kyber_pre_keys(
        &mut self,
        count: u32,
        last_resort: bool,
        now_ms: f64,
    ) -> Result<Vec<SignedPublicPreKey>, JsError> {
        let mut rng = OsRng.unwrap_err();
        let mut public = Vec::with_capacity(count as usize);
        for _ in 0..count {
            let id = self.next_kyber_pre_key_id;
            let key_pair = kem::KeyPair::generate(kem::KeyType::Kyber1024, &mut rng);
            let public_key = key_pair.public_key.serialize().into_vec();
            let signature = self
                .identity
                .key_pair
                .private_key()
                .calculate_signature(&public_key, &mut rng)
                .map_err(|error| signal_error(error.into()))?
                .into_vec();
            // Not KyberPreKeyRecord::generate: it reads the system clock.
            let record =
                KyberPreKeyRecord::new(id.into(), timestamp(now_ms), &key_pair, &signature);
            self.kyber_pre_keys.records.insert(
                id,
                KyberEntry {
                    record,
                    last_resort,
                },
            );
            self.next_kyber_pre_key_id = next_key_id(id);
            public.push(SignedPublicPreKey {
                key_id: id,
                public_key,
                signature,
            });
        }
        Ok(public)
    }

    /// Generate and keep `count` one-time EC prekeys; returns their public
    /// halves.
    #[wasm_bindgen(js_name = generatePreKeys)]
    pub fn generate_pre_keys(&mut self, count: u32) -> Vec<PublicPreKey> {
        let mut rng = OsRng.unwrap_err();
        let mut public = Vec::with_capacity(count as usize);
        for _ in 0..count {
            let id = self.next_pre_key_id;
            let key_pair = KeyPair::generate(&mut rng);
            self.pre_keys
                .records
                .insert(id, PreKeyRecord::new(id.into(), &key_pair));
            self.next_pre_key_id = next_key_id(id);
            public.push(PublicPreKey {
                key_id: id,
                public_key: key_pair.public_key.serialize().into_vec(),
            });
        }
        public
    }

    /// One-time EC prekeys not yet consumed: what tells a client to top up.
    #[wasm_bindgen(js_name = preKeyCount)]
    pub fn pre_key_count(&self) -> u32 {
        self.pre_keys.records.len() as u32
    }

    /// One-time Kyber prekeys not yet consumed (last-resort keys excluded).
    #[wasm_bindgen(js_name = kyberPreKeyCount)]
    pub fn kyber_pre_key_count(&self) -> u32 {
        self.kyber_pre_keys
            .records
            .values()
            .filter(|entry| !entry.last_resort)
            .count() as u32
    }

    /// Start a session with a remote device from its prekey bundle (PQXDH:
    /// X3DH with a Kyber prekey). Verifies both signatures against the
    /// bundle's identity key. The first `encrypt` afterwards produces a
    /// prekey message.
    ///
    /// `preKeyId` and `preKeyPublic` are the one-time EC prekey and are both
    /// absent when the server had none left.
    #[wasm_bindgen(js_name = processPreKeyBundle)]
    #[allow(clippy::too_many_arguments)]
    pub fn process_pre_key_bundle(
        &mut self,
        remote_name: &str,
        remote_device: u32,
        registration_id: u32,
        identity_key: &[u8],
        signed_pre_key_id: u32,
        signed_pre_key_public: &[u8],
        signed_pre_key_signature: &[u8],
        kyber_pre_key_id: u32,
        kyber_pre_key_public: &[u8],
        kyber_pre_key_signature: &[u8],
        pre_key_id: Option<u32>,
        pre_key_public: Option<Vec<u8>>,
        now_ms: f64,
    ) -> Result<(), JsError> {
        let remote = address(remote_name, remote_device)?;
        let pre_key = match (pre_key_id, pre_key_public) {
            (Some(id), Some(key)) => Some((
                PreKeyId::from(id),
                PublicKey::deserialize(&key).map_err(invalid)?,
            )),
            (None, None) => None,
            _ => return Err(invalid("a one-time prekey needs both its id and its key")),
        };
        let bundle = libsignal_protocol::PreKeyBundle::new(
            registration_id,
            remote.device_id(),
            pre_key,
            SignedPreKeyId::from(signed_pre_key_id),
            PublicKey::deserialize(signed_pre_key_public).map_err(invalid)?,
            signed_pre_key_signature.to_vec(),
            KyberPreKeyId::from(kyber_pre_key_id),
            kem::PublicKey::deserialize(kyber_pre_key_public).map_err(invalid)?,
            kyber_pre_key_signature.to_vec(),
            IdentityKey::decode(identity_key).map_err(invalid)?,
        )
        .map_err(signal_error)?;

        let mut rng = OsRng.unwrap_err();
        block_on(libsignal_protocol::process_prekey_bundle(
            &remote,
            &self.local,
            &mut self.sessions,
            &mut self.identity,
            &bundle,
            system_time(now_ms),
            &mut rng,
        ))
        .map_err(signal_error)
    }

    /// Whether a session with the remote device exists and can send now.
    #[wasm_bindgen(js_name = hasSession)]
    pub fn has_session(
        &self,
        remote_name: &str,
        remote_device: u32,
        now_ms: f64,
    ) -> Result<bool, JsError> {
        let remote = address(remote_name, remote_device)?;
        match self.sessions.records.get(&address_key(&remote)) {
            None => Ok(false),
            Some(record) => record
                .has_usable_sender_chain(
                    system_time(now_ms),
                    SessionUsabilityRequirements::NotStale,
                )
                .map_err(signal_error),
        }
    }

    /// Encrypt for a remote device with which a session exists.
    pub fn encrypt(
        &mut self,
        remote_name: &str,
        remote_device: u32,
        plaintext: &[u8],
        now_ms: f64,
    ) -> Result<Ciphertext, JsError> {
        let remote = address(remote_name, remote_device)?;
        let mut rng = OsRng.unwrap_err();
        let message = block_on(libsignal_protocol::message_encrypt(
            plaintext,
            &remote,
            &self.local,
            &mut self.sessions,
            &mut self.identity,
            system_time(now_ms),
            &mut rng,
        ))
        .map_err(signal_error)?;
        Ok(Ciphertext {
            message_type: message.message_type() as u8,
            body: message.serialize().to_vec(),
        })
    }

    /// Decrypt a message from a remote device. A prekey message (type 3)
    /// creates the session and consumes the prekeys it names.
    pub fn decrypt(
        &mut self,
        remote_name: &str,
        remote_device: u32,
        message_type: u8,
        body: &[u8],
    ) -> Result<Vec<u8>, JsError> {
        let remote = address(remote_name, remote_device)?;
        let message = match CiphertextMessageType::try_from(message_type) {
            Ok(CiphertextMessageType::Whisper) => {
                CiphertextMessage::SignalMessage(SignalMessage::try_from(body).map_err(signal_error)?)
            }
            Ok(CiphertextMessageType::PreKey) => CiphertextMessage::PreKeySignalMessage(
                PreKeySignalMessage::try_from(body).map_err(signal_error)?,
            ),
            _ => {
                return Err(invalid(format!(
                    "message type {message_type} is not a 1:1 message (2 or 3)"
                )));
            }
        };
        let mut rng = OsRng.unwrap_err();
        block_on(libsignal_protocol::message_decrypt(
            &message,
            &remote,
            &self.local,
            &mut self.sessions,
            &mut self.identity,
            &mut self.pre_keys,
            &self.signed_pre_keys,
            &mut self.kyber_pre_keys,
            &mut rng,
        ))
        .map_err(signal_error)
    }

    /// The identity key this device currently trusts for a remote device.
    #[wasm_bindgen(js_name = remoteIdentity)]
    pub fn remote_identity(
        &self,
        remote_name: &str,
        remote_device: u32,
    ) -> Result<Option<Vec<u8>>, JsError> {
        let remote = address(remote_name, remote_device)?;
        Ok(self
            .identity
            .known
            .get(&address_key(&remote))
            .map(|key| key.serialize().into_vec()))
    }

    /// Accept `identityKey` for a remote device, replacing any other. This is
    /// the deliberate step after an `untrusted_identity` error. Returns true
    /// when a different key was replaced.
    #[wasm_bindgen(js_name = trustIdentity)]
    pub fn trust_identity(
        &mut self,
        remote_name: &str,
        remote_device: u32,
        identity_key: &[u8],
    ) -> Result<bool, JsError> {
        let remote = address(remote_name, remote_device)?;
        let key = IdentityKey::decode(identity_key).map_err(invalid)?;
        let change = block_on(self.identity.save_identity(&remote, &key)).map_err(signal_error)?;
        Ok(change == libsignal_protocol::IdentityChange::ReplacedExisting)
    }

    /// The safety number between this identity and a remote one.
    ///
    /// `localId` and `remoteId` are stable identifiers of the two accounts
    /// (their user ids, as bytes). Both sides must pass the same pair.
    pub fn fingerprint(
        &self,
        local_id: &[u8],
        remote_id: &[u8],
        remote_identity_key: &[u8],
    ) -> Result<Fingerprint, JsError> {
        let remote_key = IdentityKey::decode(remote_identity_key).map_err(invalid)?;
        let fingerprint = libsignal_protocol::Fingerprint::new(
            FINGERPRINT_VERSION,
            FINGERPRINT_ITERATIONS,
            local_id,
            self.identity.key_pair.identity_key(),
            remote_id,
            &remote_key,
        )
        .map_err(|error| js_error("invalid_fingerprint", error))?;
        Ok(Fingerprint {
            display: fingerprint
                .display_string()
                .map_err(|error| js_error("invalid_fingerprint", error))?,
            scannable: fingerprint
                .scannable
                .serialize()
                .map_err(|error| js_error("invalid_fingerprint", error))?,
        })
    }

    /// This device's sender key for a group (a distribution id), created on
    /// first use, as the message to send to each member over a 1:1 session.
    #[wasm_bindgen(js_name = createSenderKeyDistributionMessage)]
    pub fn create_sender_key_distribution_message(
        &mut self,
        distribution: &str,
    ) -> Result<Vec<u8>, JsError> {
        let id = distribution_id(distribution)?;
        let mut rng = OsRng.unwrap_err();
        let message = block_on(libsignal_protocol::create_sender_key_distribution_message(
            &self.local,
            id,
            &mut self.sender_keys,
            &mut rng,
        ))
        .map_err(signal_error)?;
        Ok(message.serialized().to_vec())
    }

    /// Take in a member's sender key, so their group messages can be read.
    #[wasm_bindgen(js_name = processSenderKeyDistributionMessage)]
    pub fn process_sender_key_distribution_message(
        &mut self,
        sender_name: &str,
        sender_device: u32,
        message: &[u8],
    ) -> Result<(), JsError> {
        let sender = address(sender_name, sender_device)?;
        let message = SenderKeyDistributionMessage::try_from(message).map_err(signal_error)?;
        block_on(libsignal_protocol::process_sender_key_distribution_message(
            &sender,
            &message,
            &mut self.sender_keys,
        ))
        .map_err(signal_error)
    }

    /// Encrypt once for a whole group with this device's sender key.
    #[wasm_bindgen(js_name = groupEncrypt)]
    pub fn group_encrypt(&mut self, distribution: &str, plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
        let id = distribution_id(distribution)?;
        let mut rng = OsRng.unwrap_err();
        let message = block_on(libsignal_protocol::group_encrypt(
            &mut self.sender_keys,
            &self.local,
            id,
            plaintext,
            &mut rng,
        ))
        .map_err(signal_error)?;
        Ok(message.serialized().to_vec())
    }

    /// Decrypt a group message from a member whose sender key was processed.
    #[wasm_bindgen(js_name = groupDecrypt)]
    pub fn group_decrypt(
        &mut self,
        sender_name: &str,
        sender_device: u32,
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, JsError> {
        let sender = address(sender_name, sender_device)?;
        block_on(libsignal_protocol::group_decrypt(
            ciphertext,
            &mut self.sender_keys,
            &sender,
        ))
        .map_err(signal_error)
    }
}

impl CryptoStore {
    fn to_proto(&self) -> SignalResult<StateProto> {
        let mut state = StateProto {
            version: STATE_VERSION,
            local_name: self.local.name().to_owned(),
            local_device_id: self.local.device_id().into(),
            identity_key_pair: self.identity.key_pair.serialize().into_vec(),
            registration_id: self.identity.registration_id,
            next_pre_key_id: self.next_pre_key_id,
            next_signed_pre_key_id: self.next_signed_pre_key_id,
            next_kyber_pre_key_id: self.next_kyber_pre_key_id,
            app_data: self.app_data.clone(),
            ..Default::default()
        };
        for ((name, device_id), key) in &self.identity.known {
            state.identities.push(AddressedRecord {
                name: name.clone(),
                device_id: *device_id,
                record: key.serialize().into_vec(),
            });
        }
        for ((name, device_id), record) in &self.sessions.records {
            state.sessions.push(AddressedRecord {
                name: name.clone(),
                device_id: *device_id,
                record: record.serialize()?,
            });
        }
        for (id, record) in &self.pre_keys.records {
            state.pre_keys.push(KeyedRecord {
                id: *id,
                record: record.serialize()?,
            });
        }
        for (id, record) in &self.signed_pre_keys.records {
            state.signed_pre_keys.push(KeyedRecord {
                id: *id,
                record: record.serialize()?,
            });
        }
        for (id, entry) in &self.kyber_pre_keys.records {
            state.kyber_pre_keys.push(KyberRecord {
                id: *id,
                record: entry.record.serialize()?,
                last_resort: entry.last_resort,
            });
        }
        for ((kyber_pre_key_id, signed_pre_key_id), base_keys) in
            &self.kyber_pre_keys.base_keys_seen
        {
            state.kyber_base_keys_seen.push(BaseKeysSeen {
                kyber_pre_key_id: *kyber_pre_key_id,
                signed_pre_key_id: *signed_pre_key_id,
                base_keys: base_keys.clone(),
            });
        }
        for (((name, device_id), distribution), record) in &self.sender_keys.records {
            state.sender_keys.push(SenderKeyEntry {
                name: name.clone(),
                device_id: *device_id,
                distribution_id: distribution.as_bytes().to_vec(),
                record: record.serialize()?,
            });
        }
        Ok(state)
    }
}
