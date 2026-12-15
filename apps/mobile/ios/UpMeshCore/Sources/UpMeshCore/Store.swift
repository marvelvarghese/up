import Foundation

/// Seen-packet memory (packages/mesh/src/dedupe.ts): an exact window of
/// recent ids, and two rotating Bloom filters behind it for older ones.
public final class Dedupe {
    private final class Bloom {
        static let bits = 1 << 18
        static let hashes = 5
        var words = [UInt8](repeating: 0, count: Bloom.bits / 8)
        var count = 0

        private func positions(_ id: [UInt8]) -> [Int] {
            (0..<Bloom.hashes).map { i in
                (Int(id[i * 3]) << 16 | Int(id[i * 3 + 1]) << 8 | Int(id[i * 3 + 2])) % Bloom.bits
            }
        }

        func add(_ id: [UInt8]) {
            for p in positions(id) { words[p >> 3] |= 1 << (p & 7) }
            count += 1
        }

        func has(_ id: [UInt8]) -> Bool {
            positions(id).allSatisfy { words[$0 >> 3] & (1 << ($0 & 7)) != 0 }
        }
    }

    private var exact: [String: Int64] = [:]
    /// Insertion order of `exact`, oldest first.
    private var order: [String] = []
    private var current = Bloom()
    private var previous = Bloom()
    private let windowMs: Int64
    private let maxExact: Int
    private let bloomCapacity: Int

    public init(windowMs: Int64 = 12 * 3_600_000, maxExact: Int = 20_000, bloomCapacity: Int = 4_000) {
        self.windowMs = windowMs
        self.maxExact = maxExact
        self.bloomCapacity = bloomCapacity
    }

    public var size: Int { exact.count }

    public func seen(_ id: [UInt8], nowMs: Int64) -> Bool {
        guard id.count >= 15 else { return false }
        if let at = exact[MeshBytes.hex(id)], nowMs - at <= windowMs { return true }
        return current.has(id) || previous.has(id)
    }

    /// True the first time an id is seen; false after. Records it.
    @discardableResult
    public func firstSighting(_ id: [UInt8], nowMs: Int64) -> Bool {
        guard id.count >= 15 else { return false }
        let key = MeshBytes.hex(id)
        if let at = exact[key], nowMs - at <= windowMs { return false }
        if current.has(id) || previous.has(id) { return false }
        if exact[key] != nil { order.removeAll { $0 == key } }
        exact[key] = nowMs
        order.append(key)
        if current.count >= bloomCapacity {
            previous = current
            current = Bloom()
        }
        current.add(id)
        while exact.count > maxExact, let oldest = order.first {
            exact.removeValue(forKey: oldest)
            order.removeFirst()
        }
        while let oldest = order.first, let at = exact[oldest], nowMs - at > windowMs {
            exact.removeValue(forKey: oldest)
            order.removeFirst()
        }
        return true
    }
}

/// A packet held for a phone not in range yet.
public struct HeldPacket {
    public let packet: MeshPacket
    public let storedAt: Int64
    /// The neighbour it came from (its device), or nil for one handed over by the page.
    public let source: String?

    public init(packet: MeshPacket, storedAt: Int64, source: String?) {
        self.packet = packet
        self.storedAt = storedAt
        self.source = source
    }
}

/// Store-and-forward (packages/mesh/src/store.ts): up to 12 hours and 8 MB,
/// 2 MB per neighbour; past either, the oldest go first.
public final class RelayStore {
    private var held: [String: (packet: MeshPacket, bytes: Int, storedAt: Int64, source: String?)] = [:]
    private var order: [String] = []
    private var bySource: [String: Int] = [:]
    public private(set) var bytes = 0
    private let maxAgeMs: Int64
    private let maxBytes: Int
    private let maxBytesPerSource: Int

    public init(
        maxAgeMs: Int64 = MeshConstants.storeMaxAgeMs,
        maxBytes: Int = MeshConstants.storeMaxBytes,
        maxBytesPerSource: Int = MeshConstants.storeMaxBytesPerPeer
    ) {
        self.maxAgeMs = maxAgeMs
        self.maxBytes = maxBytes
        self.maxBytesPerSource = maxBytesPerSource
    }

    public var count: Int { held.count }

    public func put(_ packet: MeshPacket, nowMs: Int64, source: String? = nil, storedAt: Int64? = nil) {
        let key = MeshBytes.hex(packet.id)
        guard held[key] == nil else { return }
        let size = MeshPacket.headerBytes + packet.body.count
        guard size <= maxBytes, source == nil || size <= maxBytesPerSource else { return }
        if let source {
            while (bySource[source] ?? 0) + size > maxBytesPerSource,
                  let oldest = order.first(where: { held[$0]?.source == source }) {
                remove(oldest)
            }
        }
        held[key] = (packet, size, storedAt ?? nowMs, source)
        order.append(key)
        bytes += size
        if let source { bySource[source, default: 0] += size }
        expire(nowMs)
    }

    public func get(_ id: [UInt8], nowMs: Int64) -> MeshPacket? {
        expire(nowMs)
        return held[MeshBytes.hex(id)]?.packet
    }

    public func delete(_ id: [UInt8]) {
        remove(MeshBytes.hex(id))
    }

    public func ids(nowMs: Int64) -> [[UInt8]] {
        expire(nowMs)
        return order.compactMap { held[$0]?.packet.id }
    }

    public func entries(nowMs: Int64) -> [HeldPacket] {
        expire(nowMs)
        return order.compactMap { key in held[key].map { HeldPacket(packet: $0.packet, storedAt: $0.storedAt, source: $0.source) } }
    }

    public func removeAll() {
        held.removeAll()
        order.removeAll()
        bySource.removeAll()
        bytes = 0
    }

    private func remove(_ key: String) {
        guard let h = held.removeValue(forKey: key) else { return }
        order.removeAll { $0 == key }
        bytes -= h.bytes
        if let s = h.source {
            let left = (bySource[s] ?? 0) - h.bytes
            if left > 0 { bySource[s] = left } else { bySource.removeValue(forKey: s) }
        }
    }

    private func expire(_ nowMs: Int64) {
        while let key = order.first, let h = held[key], nowMs - h.storedAt > maxAgeMs || bytes > maxBytes {
            remove(key)
        }
    }
}
