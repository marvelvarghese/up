import CryptoKit
import Foundation

/// A mesh credential or revocation list as it travels: the signed base64url
/// payload and its Ed25519 signature (over the payload's ASCII).
public struct SignedBlob: Codable, Equatable {
    public let payload: String
    public let signature: String

    public init(payload: String, signature: String) {
        self.payload = payload
        self.signature = signature
    }
}

public struct SigningKey: Codable, Equatable {
    public let keyId: String
    public let publicKey: String

    public init(keyId: String, publicKey: String) {
        self.keyId = keyId
        self.publicKey = publicKey
    }
}

/// The claims of a verified credential that the relay uses.
public struct PeerClaims: Equatable {
    public let org: String
    public let device: String
    public let user: String
}

public enum CredentialRefusal: String, Error {
    case malformed
    case unknownKey = "unknown_key"
    case badSignature = "bad_signature"
    case otherWorkspace = "other_workspace"
    case expired
    case notYetValid = "not_yet_valid"
    case revoked
    case linkKeyMismatch = "link_key_mismatch"
}

/// Who may link (packages/mesh/src/credential.ts): a peer whose credential
/// verifies against a key from the offline pack, names this workspace, is in
/// date, is not revoked, and names as its link key the key the handshake proved.
public final class MeshTrust {
    public let org: String
    private let keys: [String: [UInt8]]
    private var revocationIat: Double = -1
    private var revoked: Set<String> = []

    public init(org: String, signingKeys: [SigningKey]) {
        self.org = org
        var keys: [String: [UInt8]] = [:]
        for k in signingKeys { if let raw = MeshBytes.fromBase64(k.publicKey) { keys[k.keyId] = raw } }
        self.keys = keys
    }

    private func open(_ signed: SignedBlob) -> Result<[String: Any], CredentialRefusal> {
        guard let payload = MeshBytes.fromBase64(signed.payload),
              let signature = MeshBytes.fromBase64(signed.signature),
              let json = try? JSONSerialization.jsonObject(with: Data(payload)),
              let claims = json as? [String: Any],
              let kid = claims["kid"] as? String
        else { return .failure(.malformed) }
        guard let raw = keys[kid], let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else {
            return .failure(.unknownKey)
        }
        guard key.isValidSignature(signature, for: Array(signed.payload.utf8)) else { return .failure(.badSignature) }
        return .success(claims)
    }

    /// Takes a revocation list if it is genuine, for this workspace and newer than the one held.
    @discardableResult
    public func acceptRevocations(_ list: SignedBlob) -> Bool {
        guard case let .success(c) = open(list),
              number(c["v"]) == 1,
              c["org"] as? String == org,
              let devices = c["devices"] as? [Any],
              let iat = number(c["iat"])
        else { return false }
        guard iat > revocationIat else { return false }
        revocationIat = iat
        revoked = Set(devices.compactMap { $0 as? String })
        return true
    }

    public func isRevoked(_ device: String) -> Bool { revoked.contains(device) }

    public func verify(_ credential: SignedBlob, nowSeconds: Int64, provenLinkKey: [UInt8]?) -> Result<PeerClaims, CredentialRefusal> {
        let c: [String: Any]
        switch open(credential) {
        case let .failure(reason): return .failure(reason)
        case let .success(claims): c = claims
        }
        guard number(c["v"]) == 1,
              let org = c["org"] as? String,
              let device = c["device"] as? String,
              let user = c["user"] as? String,
              let linkKey = c["linkKey"] as? String,
              c["identityKey"] is String,
              let iat = number(c["iat"]),
              let exp = number(c["exp"])
        else { return .failure(.malformed) }
        guard org == self.org else { return .failure(.otherWorkspace) }
        guard exp > Double(nowSeconds) else { return .failure(.expired) }
        guard iat <= Double(nowSeconds + MeshConstants.clockSkewSeconds) else { return .failure(.notYetValid) }
        guard !revoked.contains(device) else { return .failure(.revoked) }
        if let proven = provenLinkKey {
            guard let key = MeshBytes.fromBase64(linkKey) else { return .failure(.malformed) }
            guard MeshBytes.equal(key, proven) else { return .failure(.linkKeyMismatch) }
        }
        return .success(PeerClaims(org: org, device: device, user: user))
    }

    /// A JSON number (never a boolean, which NSNumber would also be).
    private func number(_ value: Any?) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        return n.doubleValue
    }
}

/// The recipient hint: `SHA-256("up-mesh/hint\0org\0device\0day")[0..16]`.
public enum Hints {
    public static func utcDay(_ nowMs: Int64) -> Int64 {
        Int64((Double(nowMs) / 86_400_000).rounded(.down))
    }

    public static func hint(org: String, device: String, day: Int64) -> [UInt8] {
        Array(Array(SHA256.hash(data: Array("up-mesh/hint\u{0}\(org)\u{0}\(device)\u{0}\(day)".utf8))).prefix(16))
    }

    /// Yesterday's, today's and tomorrow's.
    public static func mine(org: String, device: String, nowMs: Int64) -> [[UInt8]] {
        let day = utcDay(nowMs)
        return [day - 1, day, day + 1].map { hint(org: org, device: device, day: $0) }
    }
}
