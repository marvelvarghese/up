// SPDX-License-Identifier: AGPL-3.0-only

//! libsignal's store traits over plain in-memory maps.
//!
//! libsignal asks for six stores and borrows several of them mutably in one
//! call, so they are six separate structs. None of them does I/O: every
//! future they return is ready on its first poll, which is what lets
//! [`crate::block_on`] drive libsignal without an event loop. Durability is
//! JavaScript's job, through `exportState` and `importState`.

use std::collections::BTreeMap;

use async_trait::async_trait;
use libsignal_protocol::{
    CiphertextMessageType, Direction, IdentityChange, IdentityKey, IdentityKeyPair,
    IdentityKeyStore, KyberPreKeyId, KyberPreKeyRecord, KyberPreKeyStore, PreKeyId, PreKeyRecord,
    PreKeyStore, ProtocolAddress, PublicKey, SenderKeyRecord, SenderKeyStore, SessionRecord,
    SessionStore, SignalProtocolError, SignedPreKeyId, SignedPreKeyRecord, SignedPreKeyStore,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, SignalProtocolError>;

/// A remote (or local) address as a map key: the name and the device id.
pub type AddressKey = (String, u32);

pub fn address_key(address: &ProtocolAddress) -> AddressKey {
    (address.name().to_owned(), address.device_id().into())
}

pub struct IdentityStore {
    pub key_pair: IdentityKeyPair,
    pub registration_id: u32,
    pub known: BTreeMap<AddressKey, IdentityKey>,
}

#[async_trait(?Send)]
impl IdentityKeyStore for IdentityStore {
    async fn get_identity_key_pair(&self) -> Result<IdentityKeyPair> {
        Ok(self.key_pair)
    }

    async fn get_local_registration_id(&self) -> Result<u32> {
        Ok(self.registration_id)
    }

    async fn save_identity(
        &mut self,
        address: &ProtocolAddress,
        identity: &IdentityKey,
    ) -> Result<IdentityChange> {
        let previous = self.known.insert(address_key(address), *identity);
        Ok(IdentityChange::from_changed(
            previous.is_some_and(|key| key != *identity),
        ))
    }

    /// Trust on first use: an address with no recorded key is trusted, and
    /// after that only the recorded key is. A changed key is refused in both
    /// directions until the application calls `trustIdentity`, which is what
    /// puts the changed-identity banner in front of a person.
    async fn is_trusted_identity(
        &self,
        address: &ProtocolAddress,
        identity: &IdentityKey,
        _direction: Direction,
    ) -> Result<bool> {
        Ok(self
            .known
            .get(&address_key(address))
            .is_none_or(|key| key == identity))
    }

    async fn get_identity(&self, address: &ProtocolAddress) -> Result<Option<IdentityKey>> {
        Ok(self.known.get(&address_key(address)).copied())
    }
}

#[derive(Default)]
pub struct Sessions {
    pub records: BTreeMap<AddressKey, SessionRecord>,
}

#[async_trait(?Send)]
impl SessionStore for Sessions {
    async fn load_session(&self, address: &ProtocolAddress) -> Result<Option<SessionRecord>> {
        Ok(self.records.get(&address_key(address)).cloned())
    }

    async fn store_session(
        &mut self,
        address: &ProtocolAddress,
        record: &SessionRecord,
    ) -> Result<()> {
        self.records.insert(address_key(address), record.clone());
        Ok(())
    }
}

#[derive(Default)]
pub struct PreKeys {
    pub records: BTreeMap<u32, PreKeyRecord>,
}

#[async_trait(?Send)]
impl PreKeyStore for PreKeys {
    async fn get_pre_key(&self, prekey_id: PreKeyId) -> Result<PreKeyRecord> {
        self.records
            .get(&prekey_id.into())
            .cloned()
            .ok_or(SignalProtocolError::InvalidPreKeyId)
    }

    async fn save_pre_key(&mut self, prekey_id: PreKeyId, record: &PreKeyRecord) -> Result<()> {
        self.records.insert(prekey_id.into(), record.clone());
        Ok(())
    }

    async fn remove_pre_key(&mut self, prekey_id: PreKeyId) -> Result<()> {
        self.records.remove(&prekey_id.into());
        Ok(())
    }
}

#[derive(Default)]
pub struct SignedPreKeys {
    pub records: BTreeMap<u32, SignedPreKeyRecord>,
}

#[async_trait(?Send)]
impl SignedPreKeyStore for SignedPreKeys {
    async fn get_signed_pre_key(
        &self,
        signed_prekey_id: SignedPreKeyId,
    ) -> Result<SignedPreKeyRecord> {
        self.records
            .get(&signed_prekey_id.into())
            .cloned()
            .ok_or(SignalProtocolError::InvalidSignedPreKeyId)
    }

    async fn save_signed_pre_key(
        &mut self,
        signed_prekey_id: SignedPreKeyId,
        record: &SignedPreKeyRecord,
    ) -> Result<()> {
        self.records.insert(signed_prekey_id.into(), record.clone());
        Ok(())
    }
}

pub struct KyberEntry {
    pub record: KyberPreKeyRecord,
    pub last_resort: bool,
}

#[derive(Default)]
pub struct KyberPreKeys {
    pub records: BTreeMap<u32, KyberEntry>,
    /// (kyber prekey id, signed prekey id) → serialised base keys seen.
    pub base_keys_seen: BTreeMap<(u32, u32), Vec<Vec<u8>>>,
}

#[async_trait(?Send)]
impl KyberPreKeyStore for KyberPreKeys {
    async fn get_kyber_pre_key(&self, kyber_prekey_id: KyberPreKeyId) -> Result<KyberPreKeyRecord> {
        self.records
            .get(&kyber_prekey_id.into())
            .map(|entry| entry.record.clone())
            .ok_or(SignalProtocolError::InvalidKyberPreKeyId)
    }

    async fn save_kyber_pre_key(
        &mut self,
        kyber_prekey_id: KyberPreKeyId,
        record: &KyberPreKeyRecord,
    ) -> Result<()> {
        // libsignal itself never saves a Kyber key (generation goes through
        // CryptoStore, which sets the flag), so a key arriving here is kept
        // as one-time unless it replaces a last-resort one.
        let id: u32 = kyber_prekey_id.into();
        let last_resort = self.records.get(&id).is_some_and(|entry| entry.last_resort);
        self.records.insert(
            id,
            KyberEntry {
                record: record.clone(),
                last_resort,
            },
        );
        Ok(())
    }

    /// A one-time key is deleted on use. A last-resort key stays, and the
    /// base key that used it is remembered so a replayed prekey message is
    /// refused: the rule libsignal's trait documents.
    async fn mark_kyber_pre_key_used(
        &mut self,
        kyber_prekey_id: KyberPreKeyId,
        ec_prekey_id: SignedPreKeyId,
        base_key: &PublicKey,
    ) -> Result<()> {
        let id: u32 = kyber_prekey_id.into();
        let Some(entry) = self.records.get(&id) else {
            return Err(SignalProtocolError::InvalidKyberPreKeyId);
        };
        if !entry.last_resort {
            self.records.remove(&id);
            return Ok(());
        }
        let seen = self
            .base_keys_seen
            .entry((id, ec_prekey_id.into()))
            .or_default();
        let base_key = base_key.serialize().into_vec();
        if seen.contains(&base_key) {
            return Err(SignalProtocolError::InvalidMessage(
                CiphertextMessageType::PreKey,
                "reused base key".to_owned(),
            ));
        }
        seen.push(base_key);
        Ok(())
    }
}

#[derive(Default)]
pub struct SenderKeys {
    pub records: BTreeMap<(AddressKey, Uuid), SenderKeyRecord>,
}

#[async_trait(?Send)]
impl SenderKeyStore for SenderKeys {
    async fn store_sender_key(
        &mut self,
        sender: &ProtocolAddress,
        distribution_id: Uuid,
        record: &SenderKeyRecord,
    ) -> Result<()> {
        self.records
            .insert((address_key(sender), distribution_id), record.clone());
        Ok(())
    }

    async fn load_sender_key(
        &mut self,
        sender: &ProtocolAddress,
        distribution_id: Uuid,
    ) -> Result<Option<SenderKeyRecord>> {
        Ok(self
            .records
            .get(&(address_key(sender), distribution_id))
            .cloned())
    }
}
