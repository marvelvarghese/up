import Foundation

/// Small byte helpers. Everything in the core works on `[UInt8]`; `Data` only at the edges.
public enum MeshBytes {
    /// Standard or URL-safe base64, padded or not (as packages/mesh accepts).
    public static func fromBase64(_ value: String) -> [UInt8]? {
        var normal = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let rem = normal.count % 4
        if rem == 1 { return nil }
        if rem > 0 { normal += String(repeating: "=", count: 4 - rem) }
        guard let data = Data(base64Encoded: normal) else { return nil }
        return [UInt8](data)
    }

    public static func toBase64(_ bytes: [UInt8]) -> String {
        Data(bytes).base64EncodedString()
    }

    public static func hex(_ bytes: [UInt8]) -> String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    public static func random(_ count: Int) -> [UInt8] {
        var out = [UInt8](repeating: 0, count: count)
        let status = SecRandomCopyBytes(kSecRandomDefault, count, &out)
        precondition(status == errSecSuccess, "no randomness")
        return out
    }

    /// Constant-time comparison.
    public static func equal(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<a.count { diff |= a[i] ^ b[i] }
        return diff == 0
    }
}

public struct MeshError: Error, CustomStringConvertible, Equatable {
    public let description: String
    public init(_ description: String) { self.description = description }
}
