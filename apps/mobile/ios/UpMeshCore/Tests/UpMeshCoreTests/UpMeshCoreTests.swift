import CryptoKit
import Foundation
import XCTest
@testable import UpMeshCore

// Swift-only checks of the relay core. Interoperability with packages/mesh
// (the page's mesh, over the WebAssembly crypto) is tested from TypeScript:
// packages/mesh/test/native-relay.test.ts drives the upmesh-peer executable.

private let org = "org_acme"

private func b64url(_ bytes: [UInt8]) -> String {
    MeshBytes.toBase64(bytes).replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

private struct Signer {
    let key = Curve25519.Signing.PrivateKey()
    var signingKey: SigningKey { SigningKey(keyId: "msk_test", publicKey: MeshBytes.toBase64(Array(key.publicKey.rawRepresentation))) }

    func sign(_ claims: [String: Any]) -> SignedBlob {
        let json = try! JSONSerialization.data(withJSONObject: claims)
        let payload = b64url(Array(json))
        let signature = try! key.signature(for: Array(payload.utf8))
        return SignedBlob(payload: payload, signature: b64url(Array(signature)))
    }
}

private struct Phone {
    let name: String
    let device: String
    let kit: RelayKit
}

private func phone(_ signer: Signer, _ name: String, nowMs: Int64, revocations: SignedBlob? = nil, exp: Int64? = nil) -> Phone {
    let keys = NoiseHandshake.generateKeyPair()
    let iat = nowMs / 1000 - 60
    let credential = signer.sign([
        "v": 1, "org": org, "user": "usr_\(name)", "device": "dev_\(name)",
        "identityKey": MeshBytes.toBase64([UInt8](repeating: 5, count: 33)),
        "linkKey": MeshBytes.toBase64(keys.publicKey), "kid": "msk_test",
        "iat": iat, "exp": exp ?? iat + 14 * 86_400,
    ])
    let kit = RelayKit(org: org, device: "dev_\(name)", linkPrivateKey: MeshBytes.toBase64(keys.privateKey), credential: credential, signingKeys: [signer.signingKey], revocations: revocations)
    return Phone(name: name, device: "dev_\(name)", kit: kit)
}

/// Relays joined by in-memory pipes; chunks are delivered when `run()` drains the queue.
private final class Net {
    var nowMs: Int64 = 1_760_000_000_000
    var relays: [String: MeshRelay] = [:]
    var queue: [(to: String, peer: String, chunk: [UInt8])] = []
    var closed: [String: [String]] = [:]

    func add(_ p: Phone) -> MeshRelay {
        let name = p.name
        let r = try! MeshRelay(kit: p.kit, now: { [unowned self] in self.nowMs }) { [unowned self] peer, chunk in
            self.queue.append((to: peer, peer: name, chunk: chunk))
        }
        r.onPeerClosed = { [unowned self] _, reason in self.closed[name, default: []].append(reason.name) }
        relays[name] = r
        return r
    }

    /// `a` dials `b` (a starts the handshake).
    func link(_ a: String, _ b: String, mtu: Int = 185) {
        relays[a]!.peerUp(b, initiator: true, mtu: mtu)
        relays[b]!.peerUp(a, initiator: false, mtu: mtu)
        run()
    }

    func unlink(_ a: String, _ b: String) {
        relays[a]!.peerDown(b)
        relays[b]!.peerDown(a)
    }

    func run() {
        while !queue.isEmpty {
            let m = queue.removeFirst()
            relays[m.to]?.frame(m.peer, m.chunk)
        }
    }
}

/// An envelope packet from a phone that is not a relay (made here as the page would).
private func envelope(to hint: [UInt8], nowMs: Int64, body: [UInt8] = Array("sealed".utf8), ttl: UInt8 = 7) -> MeshPacket {
    MeshPacket(kind: .envelope, id: MeshBytes.random(16), ttl: ttl, to: hint, created: UInt32(nowMs / 1000), body: body)
}

final class UpMeshCoreTests: XCTestCase {
    func testPacketAndPaddingRoundTrip() throws {
        let p = MeshPacket(kind: .envelope, id: MeshBytes.random(16), ttl: 7, to: MeshBytes.random(16), created: 1_760_000_000, body: Array(repeating: 9, count: 300))
        let padded = try Padding.pad(try p.encode())
        XCTAssertEqual(padded.count, 512)
        XCTAssertEqual(try MeshPacket.decode(try Padding.unpad(padded)), p)
        var bad = padded
        bad[511] = 1
        XCTAssertThrowsError(try Padding.unpad(bad))
    }

    func testFragmentsReassembleInAnyOrder() throws {
        let frame = MeshBytes.random(3000)
        let pieces = try Fragmenter(mtu: 185).split(frame)
        XCTAssertGreaterThan(pieces.count, 1)
        let r = Reassembler()
        var out: [UInt8]?
        for p in pieces.reversed() { out = try r.accept(p, nowMs: 0) ?? out }
        XCTAssertEqual(out, frame)
        XCTAssertEqual(r.pendingCount, 0)
    }

    func testNoiseHandshakeAndTransport() throws {
        let a = NoiseHandshake.generateKeyPair()
        let b = NoiseHandshake.generateKeyPair()
        let prologue = MeshConstants.prologue(org: org)
        let i = try NoiseHandshake(initiator: true, staticPrivate: a.privateKey, prologue: prologue)
        let r = try NoiseHandshake(initiator: false, staticPrivate: b.privateKey, prologue: prologue)
        _ = try r.readMessage(try i.writeMessage([]))
        XCTAssertEqual(try i.readMessage(try r.writeMessage(Array("hello".utf8))), Array("hello".utf8))
        XCTAssertEqual(try r.readMessage(try i.writeMessage(Array("again".utf8))), Array("again".utf8))
        XCTAssertTrue(i.isFinished && r.isFinished)
        XCTAssertEqual(i.remoteStatic, b.publicKey)
        XCTAssertEqual(r.remoteStatic, a.publicKey)
        let ti = try i.intoTransport()
        let tr = try r.intoTransport()
        for n in 0..<3 {
            XCTAssertEqual(try tr.decrypt(try ti.encrypt([UInt8(n)])), [UInt8(n)])
            XCTAssertEqual(try ti.decrypt(try tr.encrypt([UInt8(n + 10)])), [UInt8(n + 10)])
        }
        // Another workspace's prologue does not link.
        let x = try NoiseHandshake(initiator: true, staticPrivate: a.privateKey, prologue: MeshConstants.prologue(org: "org_other"))
        let y = try NoiseHandshake(initiator: false, staticPrivate: b.privateKey, prologue: prologue)
        _ = try y.readMessage(try x.writeMessage([]))
        XCTAssertThrowsError(try x.readMessage(try y.writeMessage([])))
    }

    func testRelaysAcrossThreePhonesAndAcks() throws {
        let signer = Signer()
        let net = Net()
        let a = net.add(phone(signer, "a", nowMs: net.nowMs))
        let b = net.add(phone(signer, "b", nowMs: net.nowMs))
        let c = net.add(phone(signer, "c", nowMs: net.nowMs))
        net.link("a", "b")
        net.link("b", "c")
        XCTAssertEqual(b.openPeers.count, 2)
        // a's page sent an envelope for c; a's relay got it as a held packet and offers it on.
        let p = envelope(to: Hints.hint(org: org, device: "dev_c", day: Hints.utcDay(net.nowMs)), nowMs: net.nowMs)
        a.adopt(held: [HeldPacket(packet: p, storedAt: net.nowMs, source: nil)], seen: [])
        net.unlink("a", "b")
        net.link("a", "b") // a new link: a announces, b wants, b relays to c
        let back = c.takeBack()
        XCTAssertEqual(back.delivered.map(\.id), [p.id])
        XCTAssertEqual(back.delivered.first?.body, p.body)
        // c's ack reached b and a: neither holds it any more.
        XCTAssertEqual(b.held.packets, 0)
        XCTAssertEqual(a.held.packets, 0)
        XCTAssertTrue(c.takeBack().delivered.isEmpty, "delivered once")
    }

    func testStoresForAPhoneThatArrivesLater() throws {
        let signer = Signer()
        let net = Net()
        let a = net.add(phone(signer, "a", nowMs: net.nowMs))
        let b = net.add(phone(signer, "b", nowMs: net.nowMs))
        let c = net.add(phone(signer, "c", nowMs: net.nowMs))
        net.link("a", "b")
        let p = envelope(to: Hints.hint(org: org, device: "dev_c", day: Hints.utcDay(net.nowMs)), nowMs: net.nowMs)
        a.adopt(held: [HeldPacket(packet: p, storedAt: net.nowMs, source: nil)], seen: [])
        net.unlink("a", "b")
        net.link("a", "b")
        XCTAssertEqual(b.held.packets, 1)
        net.unlink("a", "b")
        net.nowMs += 3_600_000
        net.link("b", "c")
        XCTAssertEqual(c.takeBack().delivered.map(\.id), [p.id])
        XCTAssertEqual(b.held.packets, 0)
    }

    func testRefusesRevokedExpiredAndForeignCredentials() throws {
        let signer = Signer()
        let other = Signer()
        let net = Net()
        let revoked = signer.sign(["v": 1, "org": org, "kid": "msk_test", "iat": net.nowMs / 1000, "devices": ["dev_m"]])
        _ = net.add(phone(signer, "a", nowMs: net.nowMs, revocations: revoked))
        _ = net.add(phone(signer, "m", nowMs: net.nowMs))
        _ = net.add(phone(other, "x", nowMs: net.nowMs))
        _ = net.add(phone(signer, "old", nowMs: net.nowMs, exp: net.nowMs / 1000 - 1))
        net.link("m", "a")
        net.link("x", "a")
        net.link("old", "a")
        XCTAssertEqual(net.closed["a"], ["revoked", "expired"])
        // A phone trusting another key under the same id refuses a's credential first (it reads it in message 2).
        XCTAssertEqual(net.closed["x"], ["bad_signature"])
        XCTAssertTrue(net.relays["a"]!.openPeers.isEmpty)
    }

    func testRateLimitClosesAFloodingNeighbour() throws {
        let signer = Signer()
        let net = Net()
        let a = net.add(phone(signer, "a", nowMs: net.nowMs))
        _ = net.add(phone(signer, "b", nowMs: net.nowMs))
        let small = try MeshRelay(kit: phone(signer, "s", nowMs: net.nowMs).kit, now: { net.nowMs }, peerPacketsPerMinute: 5) { peer, chunk in
            net.queue.append((to: peer, peer: "s", chunk: chunk))
        }
        small.onPeerClosed = { _, reason in net.closed["s", default: []].append(reason.name) }
        net.relays["s"] = small
        net.link("a", "s")
        for _ in 0..<6 {
            a.adopt(held: [HeldPacket(packet: envelope(to: MeshBytes.random(16), nowMs: net.nowMs), storedAt: net.nowMs, source: nil)], seen: [])
        }
        net.unlink("a", "s")
        net.link("a", "s") // the announce, then six wanted packets: one more than allowed
        XCTAssertEqual(net.closed["s"]?.last, "rate_limited")
    }

    func testHintMatchesPackagesMesh() {
        // SHA-256("up-mesh/hint\0org_acme\0dev_a\0" + "20000")[0..16], as packages/mesh/src/hint.ts computes it.
        XCTAssertEqual(MeshBytes.hex(Hints.hint(org: "org_acme", device: "dev_a", day: 20_000)), "37d0f2844b20aa4d1469c82d248b928b")
        XCTAssertEqual(Hints.utcDay(86_400_000 * 3 + 5), 3)
    }
}
