import Foundation

/// Fragments (packages/mesh/src/fragment.ts):
///
///   whole:    0x00 | frame
///   fragment: 0x01 | seq u16 (BE) | index u8 | count u8 | piece
public enum Fragments {
    public static let whole: UInt8 = 0x00
    public static let fragment: UInt8 = 0x01
    public static let headerBytes = 5
    public static let minMtu = 20
    public static let maxFrameBytes = 8192

    /// Whether a frame of `frameBytes` can cross a link of `mtu` (whole, or in at most 255 fragments).
    public static func fits(_ frameBytes: Int, mtu: Int) -> Bool {
        frameBytes + 1 <= mtu || (frameBytes + (mtu - headerBytes) - 1) / (mtu - headerBytes) <= 255
    }
}

public final class Fragmenter {
    private let mtu: Int
    private var seq: UInt16 = 0

    public init(mtu: Int) throws {
        guard mtu >= Fragments.minMtu else { throw MeshError("the MTU must be at least \(Fragments.minMtu)") }
        self.mtu = mtu
    }

    public func split(_ frame: [UInt8]) throws -> [[UInt8]] {
        guard frame.count <= Fragments.maxFrameBytes else { throw MeshError("frame too large") }
        if frame.count + 1 <= mtu { return [[Fragments.whole] + frame] }
        let pieceSize = mtu - Fragments.headerBytes
        let count = (frame.count + pieceSize - 1) / pieceSize
        guard count <= 255 else { throw MeshError("frame needs more than 255 fragments at this MTU") }
        let s = seq
        seq = seq &+ 1
        var out: [[UInt8]] = []
        for i in 0..<count {
            let piece = frame[(i * pieceSize)..<min(frame.count, (i + 1) * pieceSize)]
            out.append([Fragments.fragment, UInt8(s >> 8), UInt8(s & 0xff), UInt8(i), UInt8(count)] + piece)
        }
        return out
    }
}

public final class Reassembler {
    private struct Partial {
        var count: Int
        var pieces: [[UInt8]?]
        var received: Int
        var bytes: Int
        var startedAt: Int64
    }

    private var pending: [UInt16: Partial] = [:]
    /// Arrival order, so the oldest half-frame is the one dropped.
    private var order: [UInt16] = []
    private let timeoutMs: Int64
    private let maxPending: Int

    public init(timeoutMs: Int64 = 30_000, maxPending: Int = 8) {
        self.timeoutMs = timeoutMs
        self.maxPending = maxPending
    }

    public var pendingCount: Int { pending.count }

    /// A complete frame, or nil while pieces are missing. Throws on a malformed piece.
    public func accept(_ chunk: [UInt8], nowMs: Int64) throws -> [UInt8]? {
        expire(nowMs)
        guard !chunk.isEmpty else { throw MeshError("empty chunk") }
        if chunk[0] == Fragments.whole { return Array(chunk[1...]) }
        guard chunk[0] == Fragments.fragment, chunk.count > Fragments.headerBytes else { throw MeshError("bad chunk") }
        let seq = UInt16(chunk[1]) << 8 | UInt16(chunk[2])
        let index = Int(chunk[3])
        let count = Int(chunk[4])
        guard count >= 2, index < count else { throw MeshError("bad fragment numbering") }
        var p: Partial
        if let held = pending[seq] {
            p = held
        } else {
            if pending.count >= maxPending, let oldest = order.first {
                pending.removeValue(forKey: oldest)
                order.removeFirst()
            }
            p = Partial(count: count, pieces: Array(repeating: nil, count: count), received: 0, bytes: 0, startedAt: nowMs)
            order.append(seq)
        }
        guard p.count == count else { throw MeshError("fragment count changed") }
        if p.pieces[index] != nil {
            pending[seq] = p
            return nil
        }
        let piece = Array(chunk[Fragments.headerBytes...])
        p.bytes += piece.count
        guard p.bytes <= Fragments.maxFrameBytes else {
            drop(seq)
            throw MeshError("frame too large")
        }
        p.pieces[index] = piece
        p.received += 1
        guard p.received == p.count else {
            pending[seq] = p
            return nil
        }
        drop(seq)
        return p.pieces.reduce(into: [UInt8]()) { $0 += $1! }
    }

    private func drop(_ seq: UInt16) {
        pending.removeValue(forKey: seq)
        order.removeAll { $0 == seq }
    }

    private func expire(_ nowMs: Int64) {
        for (seq, p) in pending where nowMs - p.startedAt > timeoutMs { drop(seq) }
    }
}
