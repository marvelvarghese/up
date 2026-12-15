import Foundation

public enum LinkCloseReason: Equatable {
    case refused(CredentialRefusal)
    case handshakeFailed
    case handshakeTimeout
    case decryptFailed
    case badFrame
    case rateLimited
    case closed

    public var name: String {
        switch self {
        case let .refused(r): return r.rawValue
        case .handshakeFailed: return "handshake_failed"
        case .handshakeTimeout: return "handshake_timeout"
        case .decryptFailed: return "decrypt_failed"
        case .badFrame: return "bad_frame"
        case .rateLimited: return "rate_limited"
        case .closed: return "closed"
        }
    }
}

/// This phone's side of every link: its Noise static key and its credential.
public struct LinkIdentity {
    public let linkPrivateKey: [UInt8]
    public let credential: SignedBlob

    public init(linkPrivateKey: [UInt8], credential: SignedBlob) {
        self.linkPrivateKey = linkPrivateKey
        self.credential = credential
    }
}

/// One link to one neighbour (packages/mesh/src/link.ts): the XX handshake
/// carrying each side's credential, then padded packets encrypted for the
/// link and fragmented to the MTU.
///
/// Inner frames: `0x01 | handshake message`, `0x02 | Noise ciphertext of a padded packet`.
public final class MeshLink {
    public enum State { case handshaking, open, closed }

    static let frameHandshake: UInt8 = 0x01
    static let frameData: UInt8 = 0x02
    public static let handshakeTimeoutMs: Int64 = 15_000

    public private(set) var state: State = .handshaking
    public private(set) var peer: PeerClaims?
    private var handshake: NoiseHandshake?
    private var transport: NoiseTransport?
    private let fragmenter: Fragmenter
    private let reassembler = Reassembler()
    private let initiator: Bool
    private let mtu: Int
    private let identity: LinkIdentity
    private let trust: MeshTrust
    private let now: () -> Int64
    private let startedAt: Int64
    private let send: ([UInt8]) -> Void
    var onOpen: ((PeerClaims) -> Void)?
    var onPacket: ((MeshPacket) -> Void)?
    var onClose: ((LinkCloseReason) -> Void)?

    init(initiator: Bool, mtu: Int, identity: LinkIdentity, trust: MeshTrust, now: @escaping () -> Int64, send: @escaping ([UInt8]) -> Void) throws {
        self.initiator = initiator
        self.mtu = mtu
        self.identity = identity
        self.trust = trust
        self.now = now
        self.send = send
        fragmenter = try Fragmenter(mtu: mtu)
        startedAt = now()
        handshake = try NoiseHandshake(initiator: initiator, staticPrivate: identity.linkPrivateKey, prologue: MeshConstants.prologue(org: trust.org))
    }

    /// The initiator sends the first handshake message.
    func start() {
        guard initiator, state == .handshaking, let hs = handshake else { return }
        do { try sendFrame(MeshLink.frameHandshake, try hs.writeMessage([])) } catch { close(.handshakeFailed) }
    }

    func receive(_ chunk: [UInt8]) {
        guard state != .closed else { return }
        let frame: [UInt8]?
        do { frame = try reassembler.accept(chunk, nowMs: now()) } catch { return close(.badFrame) }
        guard let frame else { return }
        guard let type = frame.first else { return close(.badFrame) }
        let body = Array(frame.dropFirst())
        if type == MeshLink.frameHandshake, state == .handshaking { return onHandshake(body) }
        if type == MeshLink.frameData, state == .open { return onData(body) }
        close(.badFrame)
    }

    /// Sends a packet over the open link; false if it is not open or the packet cannot cross it.
    @discardableResult
    func sendPacket(_ packet: MeshPacket) -> Bool {
        guard state == .open, let transport else { return false }
        do {
            let padded = try Padding.pad(try packet.encode())
            // Check it fits before encrypting: a nonce spent on a frame never sent would break the link.
            guard Fragments.fits(padded.count + 16 + 1, mtu: mtu) else { return false }
            try sendFrame(MeshLink.frameData, try transport.encrypt(padded))
            return true
        } catch {
            return false
        }
    }

    func tick() {
        if state == .handshaking, now() - startedAt > MeshLink.handshakeTimeoutMs { close(.handshakeTimeout) }
    }

    func close(_ reason: LinkCloseReason = .closed) {
        guard state != .closed else { return }
        state = .closed
        handshake = nil
        transport = nil
        onClose?(reason)
    }

    private func onHandshake(_ message: [UInt8]) {
        guard let hs = handshake else { return }
        let payload: [UInt8]
        do { payload = try hs.readMessage(message) } catch { return close(.handshakeFailed) }
        if !payload.isEmpty, !acceptPeer(payload, hs) { return }
        if !hs.isFinished {
            // Responder after message 1, or initiator after message 2: answer with our credential.
            do {
                let mine = try JSONEncoder().encode(identity.credential)
                try sendFrame(MeshLink.frameHandshake, try hs.writeMessage(Array(mine)))
            } catch {
                return close(.handshakeFailed)
            }
        }
        if hs.isFinished {
            guard let peer else { return close(.handshakeFailed) }
            do { transport = try hs.intoTransport() } catch { return close(.handshakeFailed) }
            handshake = nil
            state = .open
            onOpen?(peer)
        }
    }

    private func acceptPeer(_ payload: [UInt8], _ hs: NoiseHandshake) -> Bool {
        guard let credential = try? JSONDecoder().decode(SignedBlob.self, from: Data(payload)) else {
            close(.refused(.malformed))
            return false
        }
        guard let proven = hs.remoteStatic else {
            close(.handshakeFailed)
            return false
        }
        switch trust.verify(credential, nowSeconds: now() / 1000, provenLinkKey: proven) {
        case let .failure(reason):
            close(.refused(reason))
            return false
        case let .success(claims):
            peer = claims
            return true
        }
    }

    private func onData(_ sealed: [UInt8]) {
        let packet: MeshPacket
        do { packet = try MeshPacket.decode(try Padding.unpad(try transport!.decrypt(sealed))) } catch { return close(.decryptFailed) }
        onPacket?(packet)
    }

    private func sendFrame(_ type: UInt8, _ body: [UInt8]) throws {
        for chunk in try fragmenter.split([type] + body) { send(chunk) }
    }
}
