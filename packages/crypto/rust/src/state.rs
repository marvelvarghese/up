// SPDX-License-Identifier: AGPL-3.0-only

//! The exported form of a store: one protobuf message holding every record.
//!
//! JavaScript persists these bytes (encrypted) and hands them back to
//! `CryptoStore.importState`. The records inside are libsignal's own
//! serialisations; only this envelope is ours. Field numbers are a contract
//! with data already written to IndexedDB: add fields, never renumber.

/// Bumped only for a change an older build could not read.
pub const STATE_VERSION: u32 = 1;

#[derive(Clone, PartialEq, prost::Message)]
pub struct StateProto {
    #[prost(uint32, tag = "1")]
    pub version: u32,
    #[prost(string, tag = "2")]
    pub local_name: String,
    #[prost(uint32, tag = "3")]
    pub local_device_id: u32,
    /// libsignal's `IdentityKeyPair::serialize`.
    #[prost(bytes = "vec", tag = "4")]
    pub identity_key_pair: Vec<u8>,
    #[prost(uint32, tag = "5")]
    pub registration_id: u32,
    #[prost(uint32, tag = "6")]
    pub next_pre_key_id: u32,
    #[prost(uint32, tag = "7")]
    pub next_signed_pre_key_id: u32,
    #[prost(uint32, tag = "8")]
    pub next_kyber_pre_key_id: u32,
    /// The application's own record, kept with the keys so the two cannot
    /// drift apart: the web client stores the server's id for this device
    /// here. Opaque to this crate. Absent (empty) in states written before
    /// the field existed.
    #[prost(string, tag = "9")]
    pub app_data: String,
    /// The identity key last trusted for each remote address.
    #[prost(message, repeated, tag = "10")]
    pub identities: Vec<AddressedRecord>,
    #[prost(message, repeated, tag = "11")]
    pub sessions: Vec<AddressedRecord>,
    #[prost(message, repeated, tag = "12")]
    pub pre_keys: Vec<KeyedRecord>,
    #[prost(message, repeated, tag = "13")]
    pub signed_pre_keys: Vec<KeyedRecord>,
    #[prost(message, repeated, tag = "14")]
    pub kyber_pre_keys: Vec<KyberRecord>,
    #[prost(message, repeated, tag = "15")]
    pub kyber_base_keys_seen: Vec<BaseKeysSeen>,
    #[prost(message, repeated, tag = "16")]
    pub sender_keys: Vec<SenderKeyEntry>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct AddressedRecord {
    #[prost(string, tag = "1")]
    pub name: String,
    #[prost(uint32, tag = "2")]
    pub device_id: u32,
    #[prost(bytes = "vec", tag = "3")]
    pub record: Vec<u8>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct KeyedRecord {
    #[prost(uint32, tag = "1")]
    pub id: u32,
    #[prost(bytes = "vec", tag = "2")]
    pub record: Vec<u8>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct KyberRecord {
    #[prost(uint32, tag = "1")]
    pub id: u32,
    #[prost(bytes = "vec", tag = "2")]
    pub record: Vec<u8>,
    /// A last-resort key is kept after use; a one-time key is deleted.
    #[prost(bool, tag = "3")]
    pub last_resort: bool,
}

/// The base keys already seen with one (last-resort Kyber key, signed prekey)
/// pair. A repeat is a replayed prekey message and is refused.
#[derive(Clone, PartialEq, prost::Message)]
pub struct BaseKeysSeen {
    #[prost(uint32, tag = "1")]
    pub kyber_pre_key_id: u32,
    #[prost(uint32, tag = "2")]
    pub signed_pre_key_id: u32,
    #[prost(bytes = "vec", repeated, tag = "3")]
    pub base_keys: Vec<Vec<u8>>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct SenderKeyEntry {
    #[prost(string, tag = "1")]
    pub name: String,
    #[prost(uint32, tag = "2")]
    pub device_id: u32,
    /// The distribution id, a UUID, as its 16 bytes.
    #[prost(bytes = "vec", tag = "3")]
    pub distribution_id: Vec<u8>,
    #[prost(bytes = "vec", tag = "4")]
    pub record: Vec<u8>,
}
