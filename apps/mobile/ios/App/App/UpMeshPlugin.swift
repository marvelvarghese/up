import Capacitor
import Foundation
import Network

/// The mesh's native half on iOS (up-mesh MS-6, design decision 1): it moves
/// bytes and reports peers, and holds no rule. Routing, the Noise handshake,
/// credentials, dedupe and fragments are all in packages/mesh, in the page.
///
/// LAN transport: every phone advertises `_up-mesh._tcp` under a random
/// instance name (never a device id; a new one each start) and browses for
/// the others. Of two phones that see each other, the one whose name sorts
/// lower connects (and so starts the Noise handshake); the other accepts.
/// On a TCP connection each chunk travels as `length u16 (BE) | chunk`.
///
/// Bluetooth transport: see BleTransport.swift.
///
/// JS API: start({ transports }), stop(), send({ peer, data }) with data in
/// base64; events peerUp { peer, initiator, mtu, transport }, peerDown { peer },
/// frame { peer, data }.
@objc(UpMeshPlugin)
public class UpMeshPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UpMeshPlugin"
    public let jsName = "UpMesh"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
    ]

    static let serviceType = "_up-mesh._tcp"
    /// Largest chunk the page may hand us for one peer at a time (it fragments above this).
    static let lanMtu = 8192

    private let queue = DispatchQueue(label: "up.mesh.lan")
    private var listener: NWListener?
    private var browser: NWBrowser?
    private var myName = ""
    private var peers: [String: MeshPeerLink] = [:]
    private var ble: BleTransport?
    /// Instance names we have an outgoing connection to, so a browse update does not dial twice.
    private var dialled: Set<String> = []

    @objc func start(_ call: CAPPluginCall) {
        let wanted = call.getArray("transports", String.self) ?? ["lan", "ble"]
        queue.async {
            self.stopAll()
            var started: [String] = []
            if wanted.contains("ble") {
                let ble = BleTransport(queue: self.queue, host: self)
                ble.start()
                self.ble = ble
                started.append("ble")
            }
            guard wanted.contains("lan") else {
                call.resolve(["transports": started])
                return
            }
            self.myName = UpMeshPlugin.randomName()
            do {
                let params = NWParameters.tcp
                params.includePeerToPeer = true
                let listener = try NWListener(using: params)
                listener.service = NWListener.Service(name: self.myName, type: UpMeshPlugin.serviceType)
                listener.newConnectionHandler = { [weak self] connection in
                    self?.queue.async { self?.adopt(connection, initiator: false, remoteName: nil) }
                }
                listener.stateUpdateHandler = { [weak self] state in
                    if case .failed = state { self?.notifyListeners("error", data: ["message": "listener failed"]) }
                }
                listener.start(queue: self.queue)
                self.listener = listener

                let browseParams = NWParameters()
                browseParams.includePeerToPeer = true
                let browser = NWBrowser(for: .bonjour(type: UpMeshPlugin.serviceType, domain: nil), using: browseParams)
                browser.browseResultsChangedHandler = { [weak self] results, _ in
                    self?.queue.async { self?.consider(results) }
                }
                browser.start(queue: self.queue)
                self.browser = browser
                started.append("lan")
                call.resolve(["transports": started])
            } catch {
                call.reject("The mesh could not start: \(error.localizedDescription)")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async {
            self.stopAll()
            call.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let peer = call.getString("peer"), let data = call.getString("data"), let bytes = Data(base64Encoded: data) else {
            call.reject("send needs a peer and base64 data")
            return
        }
        queue.async {
            guard let p = self.peers[peer] else {
                call.reject("no such peer")
                return
            }
            guard bytes.count <= p.mtu else {
                call.reject("chunk larger than the MTU")
                return
            }
            p.write(bytes)
            call.resolve()
        }
    }

    /// The page closed a link (a refused credential, a broken frame): drop the connection so the phones can try again.
    @objc func disconnect(_ call: CAPPluginCall) {
        let peer = call.getString("peer") ?? ""
        queue.async {
            if let p = self.peers[peer] {
                p.close()
                self.peerDown(peer)
            }
            call.resolve()
        }
    }

    // MARK: - Discovery

    private func consider(_ results: Set<NWBrowser.Result>) {
        for result in results {
            guard case let .service(name, _, _, _) = result.endpoint else { continue }
            // The lower name dials; the other side waits for it.
            guard name != myName, myName < name, !dialled.contains(name) else { continue }
            dialled.insert(name)
            let params = NWParameters.tcp
            params.includePeerToPeer = true
            adopt(NWConnection(to: result.endpoint, using: params), initiator: true, remoteName: name)
        }
    }

    // MARK: - Connections

    private func adopt(_ connection: NWConnection, initiator: Bool, remoteName: String?) {
        let id = UUID().uuidString
        let peer = LanPeer(id: id, connection: connection, queue: queue)
        peers[id] = peer
        peer.onReady = { [weak self] in
            self?.peerUp(id, initiator: initiator, mtu: UpMeshPlugin.lanMtu, transport: "lan")
        }
        peer.onChunk = { [weak self] chunk in self?.frame(id, chunk) }
        peer.onClose = { [weak self] wasReady in
            guard let self else { return }
            if let remoteName { self.dialled.remove(remoteName) }
            if wasReady { self.peerDown(id) } else { self.peers.removeValue(forKey: id) }
        }
        peer.start()
    }

    // MARK: - What every transport reports (called on `queue`)

    func register(_ id: String, _ link: MeshPeerLink) {
        peers[id] = link
    }

    func peerUp(_ id: String, initiator: Bool, mtu: Int, transport: String) {
        notifyListeners("peerUp", data: ["peer": id, "initiator": initiator, "mtu": mtu, "transport": transport])
    }

    func frame(_ id: String, _ chunk: Data) {
        notifyListeners("frame", data: ["peer": id, "data": chunk.base64EncodedString()])
    }

    func peerDown(_ id: String) {
        guard peers.removeValue(forKey: id) != nil else { return }
        notifyListeners("peerDown", data: ["peer": id])
    }

    private func stopAll() {
        ble?.stop()
        ble = nil
        listener?.cancel()
        browser?.cancel()
        listener = nil
        browser = nil
        for p in peers.values { p.close() }
        peers.removeAll()
        dialled.removeAll()
    }

    static func randomName() -> String {
        var bytes = [UInt8](repeating: 0, count: 8)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return "up-" + bytes.map { String(format: "%02x", $0) }.joined()
    }
}

/// A link to one peer, whatever carries it.
protocol MeshPeerLink: AnyObject {
    var mtu: Int { get }
    func write(_ chunk: Data)
    func close()
}

/// One TCP link: length-prefixed chunks in both directions.
final class LanPeer: MeshPeerLink {
    let id: String
    let mtu = UpMeshPlugin.lanMtu
    private let connection: NWConnection
    private let queue: DispatchQueue
    private var ready = false
    private var closed = false
    var onReady: (() -> Void)?
    var onChunk: ((Data) -> Void)?
    var onClose: ((Bool) -> Void)?

    init(id: String, connection: NWConnection, queue: DispatchQueue) {
        self.id = id
        self.connection = connection
        self.queue = queue
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                if !self.ready {
                    self.ready = true
                    self.onReady?()
                    self.readLength()
                }
            case .failed, .cancelled:
                self.finish()
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    func write(_ chunk: Data) {
        var frame = Data([UInt8(chunk.count >> 8), UInt8(chunk.count & 0xff)])
        frame.append(chunk)
        connection.send(content: frame, completion: .contentProcessed { [weak self] error in
            if error != nil { self?.close() }
        })
    }

    func close() {
        connection.cancel()
        finish()
    }

    private func finish() {
        guard !closed else { return }
        closed = true
        onClose?(ready)
    }

    private func readLength() {
        connection.receive(minimumIncompleteLength: 2, maximumLength: 2) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            guard error == nil, let data, data.count == 2 else {
                if isComplete || error != nil { self.close() }
                return
            }
            let length = Int(data[data.startIndex]) << 8 | Int(data[data.startIndex + 1])
            guard length > 0, length <= UpMeshPlugin.lanMtu else { return self.close() }
            self.readBody(length)
        }
    }

    private func readBody(_ length: Int) {
        connection.receive(minimumIncompleteLength: length, maximumLength: length) { [weak self] data, _, _, error in
            guard let self else { return }
            guard error == nil, let data, data.count == length else { return self.close() }
            self.onChunk?(data)
            self.readLength()
        }
    }
}

/// The bridge view controller, with the app's own plugins registered.
class UpBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(UpMeshPlugin())
    }
}
