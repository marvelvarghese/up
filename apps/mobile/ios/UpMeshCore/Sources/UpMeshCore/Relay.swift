import Foundation

/// What the relay needs from the page to stand in for it: this phone's link
/// key and credential, and what it trusts (the offline pack's signing keys
/// and revocation list). No Signal key: the relay opens no envelope.
public struct RelayKit: Codable {
    public let org: String
    public let device: String
    /// Base64, 32 bytes.
    public let linkPrivateKey: String
    public let credential: SignedBlob
    public let signingKeys: [SigningKey]
    public let revocations: SignedBlob?

    public init(org: String, device: String, linkPrivateKey: String, credential: SignedBlob, signingKeys: [SigningKey], revocations: SignedBlob?) {
        self.org = org
        self.device = device
        self.linkPrivateKey = linkPrivateKey
        self.credential = credential
        self.signingKeys = signingKeys
        self.revocations = revocations
    }
}

/// What the relay hands back to the page.
public struct RelayTakeBack {
    /// Packets held for other phones, with when they were stored.
    public let held: [HeldPacket]
    /// Envelopes that arrived for this phone (or for everyone), once each, oldest first.
    public let delivered: [MeshPacket]
}

/// The relay (up-mesh MS-13): the relaying half of packages/mesh's MeshNode,
/// for while the page is suspended. It links with neighbours exactly as the
/// page does, relays and holds their packets, swaps ids on a new link, and
/// floods acks; an envelope for this phone is kept, unopened, for the page.
/// It never originates a message.
///
/// Not thread-safe: the plugin calls it on one queue.
public final class MeshRelay {
    public typealias Send = (_ peer: String, _ chunk: [UInt8]) -> Void

    /// Most envelopes kept for the page; past it the oldest go (the store still holds a copy for others).
    public static let maxDelivered = 512

    public let device: String
    private let identity: LinkIdentity
    private let trust: MeshTrust
    private let now: () -> Int64
    private let send: Send
    private let peerPacketsPerMinute: Int
    private var links: [String: MeshLink] = [:]
    private let dedupe = Dedupe()
    private let acked = Dedupe()
    private let store: RelayStore
    private var delivered: [MeshPacket] = []
    private var hints: [[UInt8]] = []
    private var hintsDay: Int64 = .min
    private var rate: [String: (windowStart: Int64, count: Int)] = [:]

    /// A link closed by the relay: drop the connection so the phones can link again.
    public var onDisconnect: ((String) -> Void)?
    public var onPeerOpen: ((String, PeerClaims) -> Void)?
    public var onPeerClosed: ((String, LinkCloseReason) -> Void)?
    /// An envelope arrived for this phone (for a content-free notification).
    public var onDelivered: ((MeshPacket) -> Void)?

    public init(kit: RelayKit, now: @escaping () -> Int64, peerPacketsPerMinute: Int = MeshConstants.peerPacketsPerMinute, store: RelayStore = RelayStore(), send: @escaping Send) throws {
        guard let key = MeshBytes.fromBase64(kit.linkPrivateKey), key.count == 32 else { throw MeshError("a link key is 32 bytes") }
        device = kit.device
        identity = LinkIdentity(linkPrivateKey: key, credential: kit.credential)
        trust = MeshTrust(org: kit.org, signingKeys: kit.signingKeys)
        if let r = kit.revocations { trust.acceptRevocations(r) }
        self.now = now
        self.send = send
        self.peerPacketsPerMinute = peerPacketsPerMinute
        self.store = store
        refreshHints()
    }

    public var org: String { trust.org }

    // MARK: - Transport events

    public func peerUp(_ peer: String, initiator: Bool, mtu: Int) {
        links[peer]?.close(.closed)
        let link: MeshLink
        do {
            link = try MeshLink(initiator: initiator, mtu: mtu, identity: identity, trust: trust, now: now) { [weak self] chunk in
                self?.send(peer, chunk)
            }
        } catch {
            onDisconnect?(peer)
            return
        }
        link.onOpen = { [weak self, weak link] claims in
            guard let self, let link else { return }
            self.announce(link)
            self.onPeerOpen?(peer, claims)
        }
        link.onPacket = { [weak self] packet in self?.onLinkPacket(peer, packet) }
        link.onClose = { [weak self, weak link] reason in
            guard let self, let link, self.links[peer] === link else { return }
            self.links.removeValue(forKey: peer)
            self.rate.removeValue(forKey: peer)
            self.onDisconnect?(peer)
            self.onPeerClosed?(peer, reason)
        }
        links[peer] = link
        link.start()
    }

    public func peerDown(_ peer: String) {
        links[peer]?.close(.closed)
    }

    public func frame(_ peer: String, _ chunk: [UInt8]) {
        links[peer]?.receive(chunk)
    }

    /// Call now and then: ends stalled handshakes, keeps the hints current.
    public func tick() {
        for link in Array(links.values) { link.tick() }
        if Hints.utcDay(now()) != hintsDay { refreshHints() }
    }

    /// Closes every link (the page is taking the radio back).
    public func closeAll() {
        for link in Array(links.values) { link.close(.closed) }
    }

    public var openPeers: [(peer: String, claims: PeerClaims)] {
        links.compactMap { peer, link in link.state == .open ? link.peer.map { (peer, $0) } : nil }
    }

    // MARK: - Hand-over with the page

    /// What the page held when it was suspended: packets for others (relayed on, as if just received) and ids it has seen.
    public func adopt(held: [HeldPacket], seen: [[UInt8]]) {
        let t = now()
        for id in seen { dedupe.firstSighting(id, nowMs: t) }
        for h in held {
            dedupe.firstSighting(h.packet.id, nowMs: t)
            store.put(h.packet, nowMs: t, source: nil, storedAt: h.storedAt)
        }
    }

    /// Everything for the page, and forgets what was delivered. The held packets stay here too until `clear()`.
    public func takeBack() -> RelayTakeBack {
        let out = RelayTakeBack(held: store.entries(nowMs: now()), delivered: delivered)
        delivered.removeAll()
        return out
    }

    /// Forgets everything (the page took it back, or the panic wipe).
    public func clear() {
        closeAll()
        store.removeAll()
        delivered.removeAll()
    }

    public var held: (packets: Int, bytes: Int) { (store.count, store.bytes) }

    // MARK: - Packets

    private func refreshHints() {
        let t = now()
        hints = Hints.mine(org: trust.org, device: device, nowMs: t)
        hintsDay = Hints.utcDay(t)
    }

    private func onLinkPacket(_ peer: String, _ incoming: MeshPacket) {
        guard let link = links[peer], let from = link.peer else { return }
        let t = now()
        // A neighbour that floods loses its link.
        if let r = rate[peer], t - r.windowStart < 60_000 {
            rate[peer] = (r.windowStart, r.count + 1)
            if r.count + 1 > peerPacketsPerMinute { return link.close(.rateLimited) }
        } else {
            rate[peer] = (t, 1)
        }
        var packet = incoming
        if packet.ttl > MeshConstants.defaultTTL { packet.ttl = MeshConstants.defaultTTL }
        let ageSeconds = t / 1000 - Int64(packet.created)
        guard ageSeconds >= -MeshConstants.maxFutureSeconds, ageSeconds * 1000 <= MeshConstants.storeMaxAgeMs else { return }
        switch packet.kind {
        case .announce:
            let missing = splitIds(packet.body).filter { !dedupe.seen($0, nowMs: t) && !acked.seen($0, nowMs: t) }
            for batch in chunked(missing) { link.sendPacket(linkLocal(.want, batch.flatMap { $0 })) }
        case .want:
            for id in splitIds(packet.body) { if let p = store.get(id, nowMs: t) { link.sendPacket(p) } }
        case .ack:
            guard dedupe.firstSighting(packet.id, nowMs: t), packet.body.count == MeshConstants.idBytes else { return }
            acked.firstSighting(packet.body, nowMs: t)
            store.delete(packet.body)
            _ = relay(except: peer, packet)
        case .envelope, .packGossip:
            guard dedupe.firstSighting(packet.id, nowMs: t) else { return }
            let forMe = hints.contains { MeshBytes.equal($0, packet.to) }
            let forAll = MeshBytes.equal(packet.to, MeshConstants.broadcastHint)
            if (forMe || forAll) && packet.kind == .envelope { keep(packet) }
            if forMe {
                if packet.kind == .envelope { flood(.ack, packet.id) }
                return
            }
            if acked.seen(packet.id, nowMs: t) { return }
            if let onward = relay(except: peer, packet) { store.put(onward, nowMs: t, source: from.device) }
        }
    }

    private func keep(_ packet: MeshPacket) {
        delivered.append(packet)
        if delivered.count > MeshRelay.maxDelivered { delivered.removeFirst(delivered.count - MeshRelay.maxDelivered) }
        onDelivered?(packet)
    }

    private func relay(except: String, _ packet: MeshPacket) -> MeshPacket? {
        guard packet.ttl > 0 else { return nil }
        var onward = packet
        onward.ttl -= 1
        for (peer, link) in links where peer != except { link.sendPacket(onward) }
        return onward
    }

    private func flood(_ kind: PacketKind, _ body: [UInt8]) {
        let packet = MeshPacket(kind: kind, id: MeshBytes.random(16), ttl: MeshConstants.defaultTTL, to: MeshConstants.broadcastHint, created: seconds(), body: body)
        dedupe.firstSighting(packet.id, nowMs: now())
        for link in links.values { link.sendPacket(packet) }
    }

    private func linkLocal(_ kind: PacketKind, _ body: [UInt8]) -> MeshPacket {
        MeshPacket(kind: kind, id: MeshBytes.random(16), ttl: 0, to: MeshConstants.broadcastHint, created: seconds(), body: body)
    }

    private func announce(_ link: MeshLink) {
        for batch in chunked(store.ids(nowMs: now())) { link.sendPacket(linkLocal(.announce, batch.flatMap { $0 })) }
    }

    private func seconds() -> UInt32 { UInt32(clamping: now() / 1000) }

    private static let idsPerPacket = (MeshConstants.maxPacketBytes - MeshPacket.headerBytes) / MeshConstants.idBytes

    private func splitIds(_ body: [UInt8]) -> [[UInt8]] {
        stride(from: 0, to: body.count - MeshConstants.idBytes + 1, by: MeshConstants.idBytes).map { Array(body[$0..<($0 + MeshConstants.idBytes)]) }
    }

    private func chunked(_ ids: [[UInt8]]) -> [[[UInt8]]] {
        stride(from: 0, to: ids.count, by: MeshRelay.idsPerPacket).map { Array(ids[$0..<min(ids.count, $0 + MeshRelay.idsPerPacket)]) }
    }
}
