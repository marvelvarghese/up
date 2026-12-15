/* @ts-self-types="./up_crypto.d.ts" */

/**
 * One encrypted 1:1 message.
 */
export class Ciphertext {
    static __wrap(ptr) {
        const obj = Object.create(Ciphertext.prototype);
        obj.__wbg_ptr = ptr;
        CiphertextFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CiphertextFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_ciphertext_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get body() {
        const ret = wasm.__wbg_get_ciphertext_body(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * libsignal's `CiphertextMessageType`: 3 is a prekey message (the first
     * messages of a session, which carry the handshake), 2 a normal one.
     * @returns {number}
     */
    get messageType() {
        const ret = wasm.__wbg_get_ciphertext_messageType(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Uint8Array | number[]} arg0
     */
    set body(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_ciphertext_body(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * libsignal's `CiphertextMessageType`: 3 is a prekey message (the first
     * messages of a session, which carry the handshake), 2 a normal one.
     * @param {number} arg0
     */
    set messageType(arg0) {
        wasm.__wbg_set_ciphertext_messageType(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) Ciphertext.prototype[Symbol.dispose] = Ciphertext.prototype.free;

/**
 * One device's whole protocol state.
 */
export class CryptoStore {
    static __wrap(ptr) {
        const obj = Object.create(CryptoStore.prototype);
        obj.__wbg_ptr = ptr;
        CryptoStoreFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CryptoStoreFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_cryptostore_free(ptr, 0);
    }
    /**
     * The application's own record, exported and imported with the keys.
     * Opaque here; empty until `setAppData` is called.
     * @returns {string}
     */
    get appData() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.cryptostore_appData(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * This device's sender key for a group (a distribution id), created on
     * first use, as the message to send to each member over a 1:1 session.
     * @param {string} distribution
     * @returns {Uint8Array}
     */
    createSenderKeyDistributionMessage(distribution) {
        const ptr0 = passStringToWasm0(distribution, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_createSenderKeyDistributionMessage(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * A linked device (UP4): a fresh store and registration id carrying an
     * existing account identity key pair (`exportIdentityKeyPair`'s bytes).
     * @param {string} name
     * @param {number} device
     * @param {Uint8Array | number[]} identity_key_pair
     * @returns {CryptoStore}
     */
    static createWithIdentity(name, device, identity_key_pair) {
        const val3 = +device;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(identity_key_pair, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_createWithIdentity(ptr0, len0, val3, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CryptoStore.__wrap(ret[0]);
    }
    /**
     * A new device: a fresh identity key pair and registration id.
     *
     * `name` is whatever names the account (a user id); `deviceId` is
     * 1..=127. Together they are this device's protocol address.
     * @param {string} name
     * @param {number} device
     * @returns {CryptoStore}
     */
    static create(name, device) {
        const val2 = +device;
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_create(ptr0, len0, val2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CryptoStore.__wrap(ret[0]);
    }
    /**
     * Decrypt a message from a remote device. A prekey message (type 3)
     * creates the session and consumes the prekeys it names.
     * @param {string} remote_name
     * @param {number} remote_device
     * @param {number} message_type
     * @param {Uint8Array | number[]} body
     * @returns {Uint8Array}
     */
    decrypt(remote_name, remote_device, message_type, body) {
        const val3 = +remote_device;
        const val4 = +message_type;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(body, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_decrypt(this.__wbg_ptr, ptr0, len0, val3, val4, ptr1, len1);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v5;
    }
    /**
     * @returns {number}
     */
    get deviceId() {
        const ret = wasm.cryptostore_deviceId(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Encrypt for a remote device with which a session exists.
     * @param {string} remote_name
     * @param {number} remote_device
     * @param {Uint8Array | number[]} plaintext
     * @param {number} now_ms
     * @returns {Ciphertext}
     */
    encrypt(remote_name, remote_device, plaintext, now_ms) {
        const val3 = +remote_device;
        const val4 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(plaintext, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_encrypt(this.__wbg_ptr, ptr0, len0, val3, ptr1, len1, val4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Ciphertext.__wrap(ret[0]);
    }
    /**
     * The serialized identity key pair (public + private) for linking a
     * second device (UP4). Callers must wrap it to the linking device's
     * ephemeral key before it ever leaves the browser.
     * @returns {Uint8Array}
     */
    exportIdentityKeyPair() {
        const ret = wasm.cryptostore_exportIdentityKeyPair(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Every record this device holds, private keys included, as bytes for
     * `importState`. The caller encrypts them before they touch disk.
     * @returns {Uint8Array}
     */
    exportState() {
        const ret = wasm.cryptostore_exportState(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The safety number between this identity and a remote one.
     *
     * `localId` and `remoteId` are stable identifiers of the two accounts
     * (their user ids, as bytes). Both sides must pass the same pair.
     * @param {Uint8Array | number[]} local_id
     * @param {Uint8Array | number[]} remote_id
     * @param {Uint8Array | number[]} remote_identity_key
     * @returns {Fingerprint}
     */
    fingerprint(local_id, remote_id, remote_identity_key) {
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(local_id, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(remote_id, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(remote_identity_key, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_fingerprint(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Fingerprint.__wrap(ret[0]);
    }
    /**
     * Generate and keep `count` Kyber-1024 prekeys; returns their public
     * halves. A last-resort key survives being used; a one-time key is
     * deleted by the session that consumes it.
     * @param {number} count
     * @param {boolean} last_resort
     * @param {number} now_ms
     * @returns {SignedPublicPreKey[]}
     */
    generateKyberPreKeys(count, last_resort, now_ms) {
        const ret = wasm.cryptostore_generateKyberPreKeys(this.__wbg_ptr, count, last_resort, now_ms);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Generate and keep `count` one-time EC prekeys; returns their public
     * halves.
     * @param {number} count
     * @returns {PublicPreKey[]}
     */
    generatePreKeys(count) {
        const ret = wasm.cryptostore_generatePreKeys(this.__wbg_ptr, count);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Generate and keep a signed EC prekey; returns its public half.
     * @param {number} now_ms
     * @returns {SignedPublicPreKey}
     */
    generateSignedPreKey(now_ms) {
        const ret = wasm.cryptostore_generateSignedPreKey(this.__wbg_ptr, now_ms);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return SignedPublicPreKey.__wrap(ret[0]);
    }
    /**
     * Decrypt a group message from a member whose sender key was processed.
     * @param {string} sender_name
     * @param {number} sender_device
     * @param {Uint8Array | number[]} ciphertext
     * @returns {Uint8Array}
     */
    groupDecrypt(sender_name, sender_device, ciphertext) {
        const val3 = +sender_device;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(sender_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_groupDecrypt(this.__wbg_ptr, ptr0, len0, val3, ptr1, len1);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v4;
    }
    /**
     * Encrypt once for a whole group with this device's sender key.
     * @param {string} distribution
     * @param {Uint8Array | number[]} plaintext
     * @returns {Uint8Array}
     */
    groupEncrypt(distribution, plaintext) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(distribution, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(plaintext, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_groupEncrypt(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v3;
    }
    /**
     * Whether a session with the remote device exists and can send now.
     * @param {string} remote_name
     * @param {number} remote_device
     * @param {number} now_ms
     * @returns {boolean}
     */
    hasSession(remote_name, remote_device, now_ms) {
        const val2 = +remote_device;
        const val3 = +now_ms;
        const ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_hasSession(this.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * The public identity key: 33 bytes, what a server stores and a bundle
     * carries.
     * @returns {Uint8Array}
     */
    get identityKey() {
        const ret = wasm.cryptostore_identityKey(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Rebuild a store from `exportState`'s bytes.
     * @param {Uint8Array | number[]} bytes
     * @returns {CryptoStore}
     */
    static importState(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_importState(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CryptoStore.__wrap(ret[0]);
    }
    /**
     * One-time Kyber prekeys not yet consumed (last-resort keys excluded).
     * @returns {number}
     */
    kyberPreKeyCount() {
        const ret = wasm.cryptostore_kyberPreKeyCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The account name half of this device's address.
     * @returns {string}
     */
    get name() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.cryptostore_name(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * One-time EC prekeys not yet consumed: what tells a client to top up.
     * @returns {number}
     */
    preKeyCount() {
        const ret = wasm.cryptostore_preKeyCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Start a session with a remote device from its prekey bundle (PQXDH:
     * X3DH with a Kyber prekey). Verifies both signatures against the
     * bundle's identity key. The first `encrypt` afterwards produces a
     * prekey message.
     *
     * `preKeyId` and `preKeyPublic` are the one-time EC prekey and are both
     * absent when the server had none left.
     * @param {string} remote_name
     * @param {number} remote_device
     * @param {number} registration_id
     * @param {Uint8Array | number[]} identity_key
     * @param {number} signed_pre_key_id
     * @param {Uint8Array | number[]} signed_pre_key_public
     * @param {Uint8Array | number[]} signed_pre_key_signature
     * @param {number} kyber_pre_key_id
     * @param {Uint8Array | number[]} kyber_pre_key_public
     * @param {Uint8Array | number[]} kyber_pre_key_signature
     * @param {number | null | undefined} pre_key_id
     * @param {Uint8Array | number[] | null | undefined} pre_key_public
     * @param {number} now_ms
     */
    processPreKeyBundle(remote_name, remote_device, registration_id, identity_key, signed_pre_key_id, signed_pre_key_public, signed_pre_key_signature, kyber_pre_key_id, kyber_pre_key_public, kyber_pre_key_signature, pre_key_id, pre_key_public, now_ms) {
        const val8 = +remote_device;
        const val9 = +registration_id;
        const val10 = +signed_pre_key_id;
        const val11 = +kyber_pre_key_id;
        const val12 = +(isLikeNone(pre_key_id) ? Number.MAX_SAFE_INTEGER : (pre_key_id) >>> 0);
        const val13 = +now_ms;
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6;
        try {
            ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(identity_key, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(signed_pre_key_public, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArray8ToWasm0(signed_pre_key_signature, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
            ptr4 = passArray8ToWasm0(kyber_pre_key_public, wasm.__wbindgen_malloc);
            len4 = WASM_VECTOR_LEN;
            ptr5 = passArray8ToWasm0(kyber_pre_key_signature, wasm.__wbindgen_malloc);
            len5 = WASM_VECTOR_LEN;
            ptr6 = isLikeNone(pre_key_public) ? 0 : passArray8ToWasm0(pre_key_public, wasm.__wbindgen_malloc);
            len6 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr6) { wasm.__wbindgen_free(ptr6, len6 * 1, 1); }
            if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 1, 1); }
            if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_processPreKeyBundle(this.__wbg_ptr, ptr0, len0, val8, val9, ptr1, len1, val10, ptr2, len2, ptr3, len3, val11, ptr4, len4, ptr5, len5, val12, ptr6, len6, val13);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Take in a member's sender key, so their group messages can be read.
     * @param {string} sender_name
     * @param {number} sender_device
     * @param {Uint8Array | number[]} message
     */
    processSenderKeyDistributionMessage(sender_name, sender_device, message) {
        const val3 = +sender_device;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(sender_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_processSenderKeyDistributionMessage(this.__wbg_ptr, ptr0, len0, val3, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get registrationId() {
        const ret = wasm.cryptostore_registrationId(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The identity key this device currently trusts for a remote device.
     * @param {string} remote_name
     * @param {number} remote_device
     * @returns {Uint8Array | undefined}
     */
    remoteIdentity(remote_name, remote_device) {
        const val2 = +remote_device;
        const ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_remoteIdentity(this.__wbg_ptr, ptr0, len0, val2);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        let v3;
        if (ret[0] !== 0) {
            v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v3;
    }
    /**
     * Sessions this device holds with other devices.
     * @returns {number}
     */
    sessionCount() {
        const ret = wasm.cryptostore_sessionCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Replace the application's record. At most 4096 bytes: it is for a few
     * identifiers, not for messages.
     * @param {string} value
     */
    setAppData(value) {
        const ptr0 = passStringToWasm0(value, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cryptostore_setAppData(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Give this device the number its server assigned at registration.
     *
     * A store is created before the server has seen it, so it starts with a
     * provisional device id. The number is part of the address every session
     * and sender key is bound to, so it can change only while there are
     * none: afterwards this fails with `invalid_argument`. Setting the id it
     * already has always succeeds.
     * @param {number} device
     */
    setLocalDeviceId(device) {
        const ret = wasm.cryptostore_setLocalDeviceId(this.__wbg_ptr, device);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Accept `identityKey` for a remote device, replacing any other. This is
     * the deliberate step after an `untrusted_identity` error. Returns true
     * when a different key was replaced.
     * @param {string} remote_name
     * @param {number} remote_device
     * @param {Uint8Array | number[]} identity_key
     * @returns {boolean}
     */
    trustIdentity(remote_name, remote_device, identity_key) {
        const val3 = +remote_device;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(remote_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(identity_key, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.cryptostore_trustIdentity(this.__wbg_ptr, ptr0, len0, val3, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
}
if (Symbol.dispose) CryptoStore.prototype[Symbol.dispose] = CryptoStore.prototype.free;

/**
 * A safety number for two identities.
 */
export class Fingerprint {
    static __wrap(ptr) {
        const obj = Object.create(Fingerprint.prototype);
        obj.__wbg_ptr = ptr;
        FingerprintFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        FingerprintFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_fingerprint_free(ptr, 0);
    }
    /**
     * Sixty decimal digits, the same on both sides.
     * @returns {string}
     */
    get display() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.__wbg_get_fingerprint_display(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The bytes behind the QR code. Each side's are its own; compare with
     * [`compare_fingerprints`].
     * @returns {Uint8Array}
     */
    get scannable() {
        const ret = wasm.__wbg_get_fingerprint_scannable(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Sixty decimal digits, the same on both sides.
     * @param {string} arg0
     */
    set display(arg0) {
        const ptr0 = passStringToWasm0(arg0, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_fingerprint_display(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * The bytes behind the QR code. Each side's are its own; compare with
     * [`compare_fingerprints`].
     * @param {Uint8Array | number[]} arg0
     */
    set scannable(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_fingerprint_scannable(this.__wbg_ptr, ptr0, len0);
    }
}
if (Symbol.dispose) Fingerprint.prototype[Symbol.dispose] = Fingerprint.prototype.free;

/**
 * One side of the XX handshake. The initiator writes first.
 */
export class NoiseHandshake {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        NoiseHandshakeFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_noisehandshake_free(ptr, 0);
    }
    /**
     * The handshake hash: identical on both sides of one handshake.
     * @returns {Uint8Array | undefined}
     */
    handshakeHash() {
        const ret = wasm.noisehandshake_handshakeHash(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Ends the handshake; this object is spent afterwards.
     * @returns {NoiseTransport}
     */
    intoTransport() {
        const ret = wasm.noisehandshake_intoTransport(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return NoiseTransport.__wrap(ret[0]);
    }
    /**
     * @returns {boolean}
     */
    isFinished() {
        const ret = wasm.noisehandshake_isFinished(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * `static_private`: this phone's 32-byte link key. `prologue`: bytes both
     * sides must agree on (the mesh binds the protocol version and the
     * workspace), or the handshake fails.
     * @param {boolean} initiator
     * @param {Uint8Array | number[]} static_private
     * @param {Uint8Array | number[]} prologue
     */
    constructor(initiator, static_private, prologue) {
        const val3 = +initiator;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(static_private, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(prologue, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.noisehandshake_new(val3, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        NoiseHandshakeFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Reads the peer's handshake message and returns its payload.
     * @param {Uint8Array | number[]} message
     * @returns {Uint8Array}
     */
    readMessage(message) {
        const ptr0 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.noisehandshake_readMessage(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * The peer's static public key, once the handshake has proven it.
     * @returns {Uint8Array | undefined}
     */
    remoteStatic() {
        const ret = wasm.noisehandshake_remoteStatic(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * The next handshake message, carrying `payload` (encrypted from the
     * second message on; the mesh sends its credential in messages 2 and 3).
     * @param {Uint8Array | number[]} payload
     * @returns {Uint8Array}
     */
    writeMessage(payload) {
        const ptr0 = passArray8ToWasm0(payload, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.noisehandshake_writeMessage(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
}
if (Symbol.dispose) NoiseHandshake.prototype[Symbol.dispose] = NoiseHandshake.prototype.free;

/**
 * The encrypted link after the handshake. Messages must be decrypted in the
 * order they were encrypted (the link is a reliable, ordered channel).
 */
export class NoiseTransport {
    static __wrap(ptr) {
        const obj = Object.create(NoiseTransport.prototype);
        obj.__wbg_ptr = ptr;
        NoiseTransportFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        NoiseTransportFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_noisetransport_free(ptr, 0);
    }
    /**
     * @param {Uint8Array | number[]} ciphertext
     * @returns {Uint8Array}
     */
    decrypt(ciphertext) {
        const ptr0 = passArray8ToWasm0(ciphertext, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.noisetransport_decrypt(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * @param {Uint8Array | number[]} plaintext
     * @returns {Uint8Array}
     */
    encrypt(plaintext) {
        const ptr0 = passArray8ToWasm0(plaintext, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.noisetransport_encrypt(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
}
if (Symbol.dispose) NoiseTransport.prototype[Symbol.dispose] = NoiseTransport.prototype.free;

/**
 * The public half of a one-time EC prekey, as a server stores it.
 */
export class PublicPreKey {
    static __wrap(ptr) {
        const obj = Object.create(PublicPreKey.prototype);
        obj.__wbg_ptr = ptr;
        PublicPreKeyFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PublicPreKeyFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_publicprekey_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get keyId() {
        const ret = wasm.__wbg_get_publicprekey_keyId(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * 33 bytes: libsignal's type byte (0x05) and the Curve25519 key.
     * @returns {Uint8Array}
     */
    get publicKey() {
        const ret = wasm.__wbg_get_publicprekey_publicKey(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} arg0
     */
    set keyId(arg0) {
        wasm.__wbg_set_publicprekey_keyId(this.__wbg_ptr, arg0);
    }
    /**
     * 33 bytes: libsignal's type byte (0x05) and the Curve25519 key.
     * @param {Uint8Array | number[]} arg0
     */
    set publicKey(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_publicprekey_publicKey(this.__wbg_ptr, ptr0, len0);
    }
}
if (Symbol.dispose) PublicPreKey.prototype[Symbol.dispose] = PublicPreKey.prototype.free;

/**
 * The public half of a signed EC prekey or a Kyber prekey, with the identity
 * key's signature over `publicKey`.
 */
export class SignedPublicPreKey {
    static __wrap(ptr) {
        const obj = Object.create(SignedPublicPreKey.prototype);
        obj.__wbg_ptr = ptr;
        SignedPublicPreKeyFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SignedPublicPreKeyFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_signedpublicprekey_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get keyId() {
        const ret = wasm.__wbg_get_signedpublicprekey_keyId(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * EC: 33 bytes. Kyber-1024: 1569 bytes (a type byte and the key).
     * @returns {Uint8Array}
     */
    get publicKey() {
        const ret = wasm.__wbg_get_signedpublicprekey_publicKey(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get signature() {
        const ret = wasm.__wbg_get_signedpublicprekey_signature(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} arg0
     */
    set keyId(arg0) {
        wasm.__wbg_set_signedpublicprekey_keyId(this.__wbg_ptr, arg0);
    }
    /**
     * EC: 33 bytes. Kyber-1024: 1569 bytes (a type byte and the key).
     * @param {Uint8Array | number[]} arg0
     */
    set publicKey(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_signedpublicprekey_publicKey(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @param {Uint8Array | number[]} arg0
     */
    set signature(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_signedpublicprekey_signature(this.__wbg_ptr, ptr0, len0);
    }
}
if (Symbol.dispose) SignedPublicPreKey.prototype[Symbol.dispose] = SignedPublicPreKey.prototype.free;

/**
 * True when the scannable fingerprint this device computed and the one it
 * scanned from the other device describe the same pair of identities.
 * @param {Uint8Array | number[]} mine
 * @param {Uint8Array | number[]} scanned
 * @returns {boolean}
 */
export function compareFingerprints(mine, scanned) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(mine, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(scanned, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.compareFingerprints(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * A new Ed25519 key pair for signing what a phone sends into the mesh
 * (up-mesh MS-10: the bridge checks it): 64 bytes, the 32-byte seed then the
 * public key. The seed never leaves the phone.
 * @returns {Uint8Array}
 */
export function ed25519GenerateKeyPair() {
    const ret = wasm.ed25519GenerateKeyPair();
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * Signs `message` with the key made from `seed` (Ed25519, RFC 8032).
 * @param {Uint8Array | number[]} seed
 * @param {Uint8Array | number[]} message
 * @returns {Uint8Array}
 */
export function ed25519Sign(seed, message) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(seed, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.ed25519Sign(ptr0, len0, ptr1, len1);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v3;
}

/**
 * Verifies an Ed25519 signature (the mesh credential and the revocation
 * list, both signed by the environment's MESH_SIGNING_KEY). False on any
 * malformed input; never throws.
 * @param {Uint8Array | number[]} public_key
 * @param {Uint8Array | number[]} message
 * @param {Uint8Array | number[]} signature
 * @returns {boolean}
 */
export function ed25519Verify(public_key, message, signature) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(public_key, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(signature, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.ed25519Verify(ptr0, len0, ptr1, len1, ptr2, len2);
    return ret !== 0;
}

/**
 * The libsignal tag this module was built from.
 * @returns {string}
 */
export function libsignalVersion() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.libsignalVersion();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * A new X25519 static key pair for the mesh link: 64 bytes, the private key
 * then the public key. The private half never leaves the phone.
 * @returns {Uint8Array}
 */
export function noiseGenerateKeyPair() {
    const ret = wasm.noiseGenerateKeyPair();
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * The name of the handshake, for logs and tests.
 * @returns {string}
 */
export function noisePattern() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.noisePattern();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Runs once when the module is instantiated: a Rust panic is otherwise an
 * opaque `unreachable` trap, so print what it said first.
 */
export function start() {
    wasm.start();
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_error_27bf4b3840640c13: function(arg0, arg1) {
            console.error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_getRandomValues_2dd18d196cda08aa: function() { return handleError(function (arg0, arg1) {
            globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
        }, arguments); },
        __wbg_getRandomValues_5d8c030b527203a6: function() { return handleError(function (arg0, arg1) {
            globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
        }, arguments); },
        __wbg_publicprekey_new: function(arg0) {
            const ret = PublicPreKey.__wrap(arg0);
            return ret;
        },
        __wbg_signedpublicprekey_new: function(arg0) {
            const ret = SignedPublicPreKey.__wrap(arg0);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./up_crypto_bg.js": import0,
    };
}

const CiphertextFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_ciphertext_free(ptr, 1));
const CryptoStoreFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_cryptostore_free(ptr, 1));
const FingerprintFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_fingerprint_free(ptr, 1));
const NoiseHandshakeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_noisehandshake_free(ptr, 1));
const NoiseTransportFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_noisetransport_free(ptr, 1));
const PublicPreKeyFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_publicprekey_free(ptr, 1));
const SignedPublicPreKeyFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_signedpublicprekey_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('up_crypto_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
