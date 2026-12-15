import CryptoKit
import Foundation

/// `Noise_XX_25519_ChaChaPoly_SHA256`, as the Noise Protocol Framework
/// (revision 34) defines it and packages/crypto's `snow` implements it:
///
///   → e
///   ← e, ee, s, es
///   → s, se
///
/// No PSK, no fallback: only what the mesh's links use.
enum Noise {
    static let protocolName = Array("Noise_XX_25519_ChaChaPoly_SHA256".utf8)
    static let dhLen = 32
    static let tagLen = 16
    static let maxMessage = 65_535

    static func sha256(_ data: [UInt8]) -> [UInt8] {
        Array(SHA256.hash(data: data))
    }

    static func hmac(_ key: [UInt8], _ data: [UInt8]) -> [UInt8] {
        Array(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
    }

    /// HKDF(chaining_key, input_key_material, 2).
    static func hkdf(_ ck: [UInt8], _ ikm: [UInt8]) -> ([UInt8], [UInt8]) {
        let temp = hmac(ck, ikm)
        let out1 = hmac(temp, [0x01])
        let out2 = hmac(temp, out1 + [0x02])
        return (out1, out2)
    }

    static func dh(_ priv: Curve25519.KeyAgreement.PrivateKey, _ pub: [UInt8]) throws -> [UInt8] {
        let key = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: pub)
        let shared = try priv.sharedSecretFromKeyAgreement(with: key)
        return shared.withUnsafeBytes { Array($0) }
    }
}

/// One direction's key and nonce.
final class CipherState {
    private var key: SymmetricKey?
    private var n: UInt64 = 0

    init(key: [UInt8]? = nil) {
        if let key { self.key = SymmetricKey(data: key) }
    }

    var hasKey: Bool { key != nil }

    /// 32 bits of zeroes, then the counter as 64 bits little-endian.
    private func nonce() throws -> ChaChaPoly.Nonce {
        guard n < UInt64.max else { throw MeshError("nonce exhausted") }
        var bytes = [UInt8](repeating: 0, count: 12)
        for i in 0..<8 { bytes[4 + i] = UInt8((n >> (8 * UInt64(i))) & 0xff) }
        return try ChaChaPoly.Nonce(data: bytes)
    }

    func encrypt(ad: [UInt8], _ plaintext: [UInt8]) throws -> [UInt8] {
        guard let key else { return plaintext }
        let box = try ChaChaPoly.seal(plaintext, using: key, nonce: try nonce(), authenticating: ad)
        n += 1
        return Array(box.ciphertext) + Array(box.tag)
    }

    func decrypt(ad: [UInt8], _ ciphertext: [UInt8]) throws -> [UInt8] {
        guard let key else { return ciphertext }
        guard ciphertext.count >= Noise.tagLen else { throw MeshError("short ciphertext") }
        let box = try ChaChaPoly.SealedBox(
            nonce: try nonce(),
            ciphertext: ciphertext[0..<(ciphertext.count - Noise.tagLen)],
            tag: ciphertext[(ciphertext.count - Noise.tagLen)...]
        )
        let plaintext = try ChaChaPoly.open(box, using: key, authenticating: ad)
        n += 1
        return Array(plaintext)
    }
}

final class SymmetricState {
    private(set) var ck: [UInt8]
    private(set) var h: [UInt8]
    private(set) var cipher = CipherState()

    init() {
        // The name is exactly HASHLEN (32) bytes, so it is h as it stands.
        h = Noise.protocolName.count <= 32
            ? Noise.protocolName + [UInt8](repeating: 0, count: 32 - Noise.protocolName.count)
            : Noise.sha256(Noise.protocolName)
        ck = h
    }

    func mixHash(_ data: [UInt8]) {
        h = Noise.sha256(h + data)
    }

    func mixKey(_ ikm: [UInt8]) {
        let (ck, k) = Noise.hkdf(ck, ikm)
        self.ck = ck
        cipher = CipherState(key: k)
    }

    func encryptAndHash(_ plaintext: [UInt8]) throws -> [UInt8] {
        let c = try cipher.encrypt(ad: h, plaintext)
        mixHash(c)
        return c
    }

    func decryptAndHash(_ ciphertext: [UInt8]) throws -> [UInt8] {
        let p = try cipher.decrypt(ad: h, ciphertext)
        mixHash(ciphertext)
        return p
    }

    func split() -> (CipherState, CipherState) {
        let (k1, k2) = Noise.hkdf(ck, [])
        return (CipherState(key: k1), CipherState(key: k2))
    }
}

/// The XX handshake for one link.
public final class NoiseHandshake {
    private let initiator: Bool
    private let s: Curve25519.KeyAgreement.PrivateKey
    private var e: Curve25519.KeyAgreement.PrivateKey?
    private var re: [UInt8]?
    private var rs: [UInt8]?
    private let ss = SymmetricState()
    /// Messages written or read so far: 0, 1, 2, then 3 when finished.
    private var step = 0

    public init(initiator: Bool, staticPrivate: [UInt8], prologue: [UInt8]) throws {
        self.initiator = initiator
        s = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: staticPrivate)
        ss.mixHash(prologue)
    }

    public var isFinished: Bool { step == 3 }

    /// The peer's static key, once the handshake has carried it.
    public var remoteStatic: [UInt8]? { rs }

    /// Whether it is this side's turn to write.
    private var myTurn: Bool { initiator ? (step == 0 || step == 2) : step == 1 }

    public func writeMessage(_ payload: [UInt8]) throws -> [UInt8] {
        guard step < 3, myTurn else { throw MeshError("not this side's turn to write") }
        var out: [UInt8] = []
        switch step {
        case 0: // → e
            let e = Curve25519.KeyAgreement.PrivateKey()
            self.e = e
            let pub = Array(e.publicKey.rawRepresentation)
            out += pub
            ss.mixHash(pub)
        case 1: // ← e, ee, s, es
            let e = Curve25519.KeyAgreement.PrivateKey()
            self.e = e
            let pub = Array(e.publicKey.rawRepresentation)
            out += pub
            ss.mixHash(pub)
            ss.mixKey(try Noise.dh(e, re!))
            out += try ss.encryptAndHash(Array(s.publicKey.rawRepresentation))
            ss.mixKey(try Noise.dh(s, re!))
        default: // → s, se
            out += try ss.encryptAndHash(Array(s.publicKey.rawRepresentation))
            ss.mixKey(try Noise.dh(s, re!))
        }
        out += try ss.encryptAndHash(payload)
        guard out.count <= Noise.maxMessage else { throw MeshError("handshake message too large") }
        step += 1
        return out
    }

    public func readMessage(_ message: [UInt8]) throws -> [UInt8] {
        guard step < 3, !myTurn else { throw MeshError("not this side's turn to read") }
        guard message.count <= Noise.maxMessage else { throw MeshError("handshake message too large") }
        var rest = message[...]
        func take(_ n: Int) throws -> [UInt8] {
            guard rest.count >= n else { throw MeshError("short handshake message") }
            let out = Array(rest.prefix(n))
            rest = rest.dropFirst(n)
            return out
        }
        let sLen = Noise.dhLen + Noise.tagLen
        switch step {
        case 0: // responder reads → e
            let re = try take(Noise.dhLen)
            self.re = re
            ss.mixHash(re)
        case 1: // initiator reads ← e, ee, s, es
            let re = try take(Noise.dhLen)
            self.re = re
            ss.mixHash(re)
            ss.mixKey(try Noise.dh(e!, re))
            let rs = try ss.decryptAndHash(try take(sLen))
            self.rs = rs
            ss.mixKey(try Noise.dh(e!, rs))
        default: // responder reads → s, se
            let rs = try ss.decryptAndHash(try take(sLen))
            self.rs = rs
            ss.mixKey(try Noise.dh(e!, rs))
        }
        let payload = try ss.decryptAndHash(Array(rest))
        step += 1
        return payload
    }

    /// The transport keys, once finished: the initiator sends with the first.
    public func intoTransport() throws -> NoiseTransport {
        guard isFinished else { throw MeshError("handshake not finished") }
        let (c1, c2) = ss.split()
        return initiator ? NoiseTransport(send: c1, receive: c2) : NoiseTransport(send: c2, receive: c1)
    }

    /// A new static key pair: 32 bytes private, 32 bytes public.
    public static func generateKeyPair() -> (privateKey: [UInt8], publicKey: [UInt8]) {
        let k = Curve25519.KeyAgreement.PrivateKey()
        return (Array(k.rawRepresentation), Array(k.publicKey.rawRepresentation))
    }
}

public final class NoiseTransport {
    private let send: CipherState
    private let receive: CipherState

    init(send: CipherState, receive: CipherState) {
        self.send = send
        self.receive = receive
    }

    public func encrypt(_ plaintext: [UInt8]) throws -> [UInt8] {
        guard plaintext.count + Noise.tagLen <= Noise.maxMessage else { throw MeshError("message too large") }
        return try send.encrypt(ad: [], plaintext)
    }

    public func decrypt(_ ciphertext: [UInt8]) throws -> [UInt8] {
        guard ciphertext.count <= Noise.maxMessage else { throw MeshError("message too large") }
        return try receive.decrypt(ad: [], ciphertext)
    }
}
