import Foundation

/// The mesh's numbers (packages/mesh/src/constants.ts). Every phone must agree on them.
public enum MeshConstants {
    public static let version: UInt8 = 1
    public static let defaultTTL: UInt8 = 7
    public static let idBytes = 16
    public static let hintBytes = 16
    public static let paddingBuckets = [256, 512, 1024, 2048, 4096]
    public static let maxPacketBytes = 4096 - 2
    public static let storeMaxAgeMs: Int64 = 12 * 3_600_000
    public static let storeMaxBytes = 8 * 1024 * 1024
    public static let storeMaxBytesPerPeer = 2 * 1024 * 1024
    public static let peerPacketsPerMinute = 600
    public static let maxFutureSeconds: Int64 = 10 * 60
    public static let clockSkewSeconds: Int64 = 10 * 60
    public static let broadcastHint = [UInt8](repeating: 0, count: 16)

    /// Bound into every link handshake: `up-mesh/<version>\0<org>`.
    public static func prologue(org: String) -> [UInt8] {
        Array("up-mesh/\(version)\u{0}\(org)".utf8)
    }
}

public enum PacketKind: UInt8 {
    case envelope = 1
    case ack = 2
    case announce = 3
    case packGossip = 4
    case want = 5
}

/// `v u8 | kind u8 | id 16 B | ttl u8 | to 16 B | created u32 (BE) | body`
public struct MeshPacket: Equatable {
    public var kind: PacketKind
    public var id: [UInt8]
    public var ttl: UInt8
    public var to: [UInt8]
    public var created: UInt32
    public var body: [UInt8]

    public static let headerBytes = 1 + 1 + 16 + 1 + 16 + 4

    public init(kind: PacketKind, id: [UInt8], ttl: UInt8, to: [UInt8], created: UInt32, body: [UInt8]) {
        self.kind = kind
        self.id = id
        self.ttl = ttl
        self.to = to
        self.created = created
        self.body = body
    }

    public func encode() throws -> [UInt8] {
        guard id.count == MeshConstants.idBytes else { throw MeshError("a packet id is 16 bytes") }
        guard to.count == MeshConstants.hintBytes else { throw MeshError("a recipient hint is 16 bytes") }
        let size = MeshPacket.headerBytes + body.count
        guard size <= MeshConstants.maxPacketBytes else { throw MeshError("packet too large") }
        var out = [UInt8]()
        out.reserveCapacity(size)
        out.append(MeshConstants.version)
        out.append(kind.rawValue)
        out += id
        out.append(ttl)
        out += to
        out += [UInt8(created >> 24 & 0xff), UInt8(created >> 16 & 0xff), UInt8(created >> 8 & 0xff), UInt8(created & 0xff)]
        out += body
        return out
    }

    public static func decode(_ bytes: [UInt8]) throws -> MeshPacket {
        guard bytes.count >= headerBytes else { throw MeshError("short packet") }
        guard bytes[0] == MeshConstants.version else { throw MeshError("unknown mesh version") }
        guard let kind = PacketKind(rawValue: bytes[1]) else { throw MeshError("unknown packet kind") }
        let created = UInt32(bytes[35]) << 24 | UInt32(bytes[36]) << 16 | UInt32(bytes[37]) << 8 | UInt32(bytes[38])
        return MeshPacket(
            kind: kind,
            id: Array(bytes[2..<18]),
            ttl: bytes[18],
            to: Array(bytes[19..<35]),
            created: created,
            body: Array(bytes[headerBytes...])
        )
    }
}

/// `len u16 (BE) | packet | zeroes` up to the smallest bucket it fits.
public enum Padding {
    public static func bucket(for size: Int) throws -> Int {
        for b in MeshConstants.paddingBuckets where size + 2 <= b { return b }
        throw MeshError("packet too large")
    }

    public static func pad(_ packet: [UInt8]) throws -> [UInt8] {
        var out = [UInt8](repeating: 0, count: try bucket(for: packet.count))
        out[0] = UInt8(packet.count >> 8)
        out[1] = UInt8(packet.count & 0xff)
        out.replaceSubrange(2..<(2 + packet.count), with: packet)
        return out
    }

    public static func unpad(_ padded: [UInt8]) throws -> [UInt8] {
        guard MeshConstants.paddingBuckets.contains(padded.count) else { throw MeshError("not a padding bucket") }
        let len = Int(padded[0]) << 8 | Int(padded[1])
        guard len + 2 <= padded.count else { throw MeshError("bad padded length") }
        for i in (2 + len)..<padded.count where padded[i] != 0 { throw MeshError("padding is not zero") }
        return Array(padded[2..<(2 + len)])
    }
}
