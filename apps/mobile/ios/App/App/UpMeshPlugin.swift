import Capacitor
import CoreBluetooth
import Foundation
import Network
import UIKit
import UpMeshCore
import UserNotifications

/// The mesh's native half on iOS (up-mesh MS-6, design decision 1): while Up
/// is on screen it moves bytes and reports peers, and holds no rule. Routing,
/// the Noise handshake, credentials, dedupe and fragments are in
/// packages/mesh, in the page. While Up is off screen the relay in UpMeshCore
/// (a Swift copy of those rules, MS-13) has the Bluetooth links instead.
///
/// LAN transport: every phone advertises `_up-mesh._tcp` under a random
/// instance name (never a device id; a new one each start) and browses for
/// the others. Of two phones that see each other, the one whose name sorts
/// lower connects (and so starts the Noise handshake); the other accepts.
/// On a TCP connection each chunk travels as `length u16 (BE) | chunk`.
///
/// Bluetooth transport: see BleTransport.swift.
///
/// The background relay (MS-13): iOS suspends the page soon after Up leaves
/// the screen, so the page cannot relay from a pocket. The page hands the
/// plugin what it links with (`configureRelay`: its link key, credential and
/// pack) and, as it goes, what it holds for others (`handoff`). When Up
/// leaves the screen the plugin ends the page's Bluetooth links and every new
/// one goes to MeshRelay (UpMeshCore), which links, relays, holds and acks as
/// the page does and opens no envelope. When Up returns the relay's links end,
/// the page's come back, and the page collects what the relay held and what
/// arrived for this phone (`takeBack`, after the `relayEnded` event).
/// The local network is off while Up is in the background (iOS suspends it).
///
/// JS API: start({ transports }), stop(), send({ peer, data }) with data in
/// base64, disconnect({ peer }); configureRelay(kit), handoff({ held, seen }),
/// takeBack(), clearRelay(); permissions(), openSettings() (MS-14); events peerUp { peer, initiator, mtu, transport },
/// peerDown { peer }, frame { peer, data }, relayEnded { delivered, held }.
@objc(UpMeshPlugin)
public class UpMeshPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UpMeshPlugin"
    public let jsName = "UpMesh"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureRelay", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "handoff", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeBack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearRelay", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "permissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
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
    /// The transports the page asked for, to bring the local network back on return.
    private var wanted: [String] = []

    // MARK: Background relay state (MS-13), all on `queue`.
    private var relay: MeshRelay?
    /// Kept across a new kit, so a refreshed credential does not drop what is held.
    private let relayStore = RelayStore()
    /// Up is off screen and the relay has the radio.
    private var relayMode = false
    /// Links the relay owns (the rest are the page's).
    private var relayPeers: Set<String> = []
    private var relayTimer: DispatchSourceTimer?
    private var lastNotified: Date = .distantPast
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
                self?.enterBackground()
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { self?.endRelay() }
            },
        ]
    }

    deinit {
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    @objc func start(_ call: CAPPluginCall) {
        let wanted = call.getArray("transports", String.self) ?? ["lan", "ble"]
        queue.async {
            self.stopAll()
            self.wanted = wanted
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
            do {
                try self.startLan()
                started.append("lan")
                call.resolve(["transports": started])
            } catch {
                call.reject("The mesh could not start: \(error.localizedDescription)")
            }
        }
    }

    private func startLan() throws {
        myName = UpMeshPlugin.randomName()
        let params = NWParameters.tcp
        params.includePeerToPeer = true
        let listener = try NWListener(using: params)
        listener.service = NWListener.Service(name: myName, type: UpMeshPlugin.serviceType)
        listener.newConnectionHandler = { [weak self] connection in
            self?.queue.async { self?.adopt(connection, initiator: false, remoteName: nil) }
        }
        listener.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.notifyListeners("error", data: ["message": "listener failed"]) }
        }
        listener.start(queue: queue)
        self.listener = listener

        let browseParams = NWParameters()
        browseParams.includePeerToPeer = true
        let browser = NWBrowser(for: .bonjour(type: UpMeshPlugin.serviceType, domain: nil), using: browseParams)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            self?.queue.async { self?.consider(results) }
        }
        browser.start(queue: queue)
        self.browser = browser
    }

    private func stopLan() {
        listener?.cancel()
        browser?.cancel()
        listener = nil
        browser = nil
        for (id, p) in peers where p is LanPeer {
            p.close()
            peerDown(id)
        }
        dialled.removeAll()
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
            self.drop(peer)
            call.resolve()
        }
    }

    private func drop(_ peer: String) {
        guard let p = peers[peer] else { return }
        p.close()
        peerDown(peer)
    }

    // MARK: - The background relay (MS-13)

    /// What the relay links with: { org, device, linkPrivateKey, credential, signingKeys, revocations }.
    @objc func configureRelay(_ call: CAPPluginCall) {
        let kit: RelayKit
        do {
            let data = try JSONSerialization.data(withJSONObject: call.options ?? [:])
            kit = try JSONDecoder().decode(RelayKit.self, from: data)
        } catch {
            call.reject("configureRelay needs a relay kit")
            return
        }
        queue.async { [weak self] in
            guard let self else { return call.resolve() }
            // While the relay has the radio the page is suspended: a new kit waits for its next call.
            guard !self.relayMode else { return call.resolve() }
            do {
                let relay = try MeshRelay(kit: kit, now: { Int64(Date().timeIntervalSince1970 * 1000) }, store: self.relayStore) { [weak self] peer, chunk in
                    self?.peers[peer]?.write(Data(chunk))
                }
                relay.onDisconnect = { [weak self] peer in self?.drop(peer) }
                relay.onDelivered = { [weak self] _ in self?.notifyNearby() }
                self.relay = relay
                call.resolve()
            } catch {
                call.reject("The relay could not start: \(error)")
            }
        }
    }

    /// What the page holds for others ({ packet, storedAt }, packets in base64) and ids it has seen.
    @objc func handoff(_ call: CAPPluginCall) {
        let held = (call.getArray("held") as? [[String: Any]] ?? []).compactMap { h -> HeldPacket? in
            guard let b64 = h["packet"] as? String, let bytes = MeshBytes.fromBase64(b64), let packet = try? MeshPacket.decode(bytes) else { return nil }
            let storedAt = (h["storedAt"] as? NSNumber)?.int64Value ?? Int64(Date().timeIntervalSince1970 * 1000)
            return HeldPacket(packet: packet, storedAt: storedAt, source: nil)
        }
        let seen = (call.getArray("seen", String.self) ?? []).compactMap { MeshBytes.fromBase64($0) }
        queue.async {
            self.relay?.adopt(held: held, seen: seen)
            call.resolve()
        }
    }

    /// What the relay held for others and what arrived for this phone; the relay forgets both.
    @objc func takeBack(_ call: CAPPluginCall) {
        queue.async {
            guard let relay = self.relay, !self.relayMode else {
                return call.resolve(["held": [], "delivered": []])
            }
            let back = relay.takeBack()
            self.relayStore.removeAll()
            call.resolve([
                "held": back.held.compactMap { h -> [String: Any]? in
                    guard let bytes = try? h.packet.encode() else { return nil }
                    return ["packet": MeshBytes.toBase64(bytes), "storedAt": h.storedAt]
                },
                "delivered": back.delivered.compactMap { (try? $0.encode()).map(MeshBytes.toBase64) },
            ])
        }
    }

    /// The panic wipe: the relay forgets its key, its credential and everything it held.
    @objc func clearRelay(_ call: CAPPluginCall) {
        queue.async {
            self.relay?.clear()
            self.relay = nil
            self.relayStore.removeAll()
            self.relayPeers.removeAll()
            self.relayMode = false
            self.relayTimer?.cancel()
            self.relayTimer = nil
            call.resolve()
        }
    }

    // MARK: - Permissions (MS-14)

    /// What iOS lets Up use, without asking for anything. iOS has no way to
    /// ask whether the local network is allowed, so that one is "unknown".
    @objc func permissions(_ call: CAPPluginCall) {
        let bluetooth: String
        switch CBCentralManager.authorization {
        case .allowedAlways: bluetooth = "granted"
        case .denied, .restricted: bluetooth = "denied"
        case .notDetermined: bluetooth = "prompt"
        @unknown default: bluetooth = "unknown"
        }
        call.resolve(["bluetooth": bluetooth, "localNetwork": "unknown"])
    }

    /// Up's page in the Settings app, where Bluetooth and Local Network are switched.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("The settings could not be opened")
                return
            }
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() } else { call.reject("The settings could not be opened") }
            }
        }
    }

    private func enterBackground() {
        // A few seconds to hand the radio over before iOS suspends us; Bluetooth then wakes us.
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        task = app.beginBackgroundTask(withName: "up.mesh.relay") { app.endBackgroundTask(task) }
        queue.async {
            self.beginRelay()
            DispatchQueue.main.async { app.endBackgroundTask(task) }
        }
    }

    /// The page's links end; the next ones are the relay's.
    private func beginRelay() {
        guard relay != nil, ble != nil, !relayMode else { return }
        relayMode = true
        stopLan()
        for id in Array(peers.keys) where !relayPeers.contains(id) { drop(id) }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { [weak self] in self?.relay?.tick() }
        timer.resume()
        relayTimer = timer
    }

    /// Up is back on screen: the relay's links end, the page's come back.
    private func endRelay() {
        guard relayMode else { return }
        relayMode = false
        relayTimer?.cancel()
        relayTimer = nil
        relay?.closeAll()
        for id in relayPeers { drop(id) }
        relayPeers.removeAll()
        if wanted.contains("lan"), listener == nil { try? startLan() }
        let held = relay?.held.packets ?? 0
        notifyListeners("relayEnded", data: ["held": held], retainUntilConsumed: true)
    }

    /// A content-free local notification, at most once a minute, if the user allowed notifications.
    private func notifyNearby() {
        guard relayMode, Date().timeIntervalSince(lastNotified) > 60 else { return }
        lastNotified = Date()
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized else { return }
            let content = UNMutableNotificationContent()
            content.title = "Up"
            content.body = "New message nearby"
            content.sound = .default
            center.add(UNNotificationRequest(identifier: "up.mesh.nearby", content: content, trigger: nil))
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
        if relayMode, let relay {
            relayPeers.insert(id)
            relay.peerUp(id, initiator: initiator, mtu: mtu)
            return
        }
        notifyListeners("peerUp", data: ["peer": id, "initiator": initiator, "mtu": mtu, "transport": transport])
    }

    func frame(_ id: String, _ chunk: Data) {
        if relayPeers.contains(id) {
            relay?.frame(id, [UInt8](chunk))
            return
        }
        notifyListeners("frame", data: ["peer": id, "data": chunk.base64EncodedString()])
    }

    func peerDown(_ id: String) {
        guard peers.removeValue(forKey: id) != nil else { return }
        if relayPeers.remove(id) != nil {
            relay?.peerDown(id)
            return
        }
        notifyListeners("peerDown", data: ["peer": id])
    }

    private func stopAll() {
        relay?.closeAll()
        relayPeers.removeAll()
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
        bridge?.registerPluginInstance(UpCallsPlugin())
        bridge?.registerPluginInstance(UpLockPlugin())
    }
}
