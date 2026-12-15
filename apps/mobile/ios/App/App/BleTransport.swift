import CoreBluetooth
import Foundation

/// The mesh's Bluetooth LE transport on iOS (up-mesh MS-7).
///
/// One GATT service, and every phone is both a peripheral (advertising it)
/// and a central (scanning for it):
///
///   inbox   write without response   central → peripheral chunks
///   outbox  notify                   peripheral → central chunks
///   token   read                     8 random bytes, new each start
///
/// Two phones usually find each other both ways. After connecting, the
/// central reads the peripheral's token: the side with the LOWER token keeps
/// the connection as central (and starts the Noise handshake); the other
/// drops its own connection and waits to be subscribed to. One link per pair.
///
/// Flow control: the central writes only while `canSendWriteWithoutResponse`,
/// the peripheral notifies until `updateValue` says the queue is full; both
/// resume on the matching "ready" callback. The page fragments to each
/// link's MTU (the negotiated maximum write / update length).
enum UpMeshBle {
    static let service = CBUUID(string: "8A3E0001-5C6B-4F1E-9D2A-7C1B3E5F0A01")
    static let inbox = CBUUID(string: "8A3E0002-5C6B-4F1E-9D2A-7C1B3E5F0A01")
    static let outbox = CBUUID(string: "8A3E0003-5C6B-4F1E-9D2A-7C1B3E5F0A01")
    static let token = CBUUID(string: "8A3E0004-5C6B-4F1E-9D2A-7C1B3E5F0A01")
}

final class BleTransport: NSObject {
    private let queue: DispatchQueue
    private weak var host: UpMeshPlugin?
    private let token: Data
    private var central: CBCentralManager?
    private var peripheralManager: CBPeripheralManager?
    private var outbox: CBMutableCharacteristic?
    private var stopped = false

    /// Central role: peripherals we have connected to, by their identifier.
    private var outgoing: [UUID: CentralSide] = [:]
    /// Peripheral role: centrals subscribed to us, by their identifier.
    private var incoming: [UUID: PeripheralSide] = [:]
    /// Peripherals whose token is lower than ours: they connect to us, not we to them.
    private var yielded: Set<UUID> = []

    init(queue: DispatchQueue, host: UpMeshPlugin) {
        self.queue = queue
        self.host = host
        var bytes = [UInt8](repeating: 0, count: 8)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        token = Data(bytes)
    }

    func start() {
        central = CBCentralManager(delegate: self, queue: queue, options: [CBCentralManagerOptionShowPowerAlertKey: false])
        peripheralManager = CBPeripheralManager(delegate: self, queue: queue, options: nil)
    }

    func stop() {
        stopped = true
        central?.stopScan()
        for side in outgoing.values { central?.cancelPeripheralConnection(side.peripheral) }
        peripheralManager?.stopAdvertising()
        peripheralManager?.removeAllServices()
        for side in outgoing.values where side.linkId != nil { host?.peerDown(side.linkId!) }
        for side in incoming.values { host?.peerDown(side.id) }
        outgoing.removeAll()
        incoming.removeAll()
        central = nil
        peripheralManager = nil
    }

    private func scan() {
        guard !stopped, let central, central.state == .poweredOn else { return }
        central.scanForPeripherals(withServices: [UpMeshBle.service], options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
    }
}

// MARK: - Central role

extension BleTransport: CBCentralManagerDelegate, CBPeripheralDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn { scan() }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let id = peripheral.identifier
        guard !stopped, outgoing[id] == nil, !yielded.contains(id) else { return }
        outgoing[id] = CentralSide(peripheral: peripheral)
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([UpMeshBle.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        dropOutgoing(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        dropOutgoing(peripheral)
    }

    private func dropOutgoing(_ peripheral: CBPeripheral) {
        guard let side = outgoing.removeValue(forKey: peripheral.identifier) else { return }
        if let linkId = side.linkId { host?.peerDown(linkId) }
        // Discovery reports a peripheral once per scan: scan again to find it when it returns.
        central?.stopScan()
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in self?.scan() }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let service = peripheral.services?.first(where: { $0.uuid == UpMeshBle.service }) else {
            central?.cancelPeripheralConnection(peripheral)
            return
        }
        peripheral.discoverCharacteristics([UpMeshBle.inbox, UpMeshBle.outbox, UpMeshBle.token], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let side = outgoing[peripheral.identifier] else { return }
        for c in service.characteristics ?? [] {
            switch c.uuid {
            case UpMeshBle.inbox: side.inbox = c
            case UpMeshBle.outbox: side.outbox = c
            case UpMeshBle.token: side.tokenCharacteristic = c
            default: break
            }
        }
        guard side.inbox != nil, side.outbox != nil, let t = side.tokenCharacteristic else {
            central?.cancelPeripheralConnection(peripheral)
            return
        }
        peripheral.readValue(for: t)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let side = outgoing[peripheral.identifier], let value = characteristic.value, error == nil else { return }
        if characteristic.uuid == UpMeshBle.token {
            if value.lexicographicallyPrecedes(token) || value == token {
                // Their token is lower: they keep the link as central. Let go and wait for them.
                let id = peripheral.identifier
                yielded.insert(id)
                central?.cancelPeripheralConnection(peripheral)
                // If they never come (their scan is off), try again later.
                queue.asyncAfter(deadline: .now() + 20) { [weak self] in self?.yielded.remove(id) }
                return
            }
            peripheral.setNotifyValue(true, for: side.outbox!)
        } else if characteristic.uuid == UpMeshBle.outbox, let linkId = side.linkId {
            host?.frame(linkId, value)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard let side = outgoing[peripheral.identifier], characteristic.uuid == UpMeshBle.outbox else { return }
        guard error == nil, characteristic.isNotifying, side.linkId == nil, let host else {
            if error != nil { central?.cancelPeripheralConnection(peripheral) }
            return
        }
        let linkId = UUID().uuidString
        side.linkId = linkId
        side.central = central
        host.register(linkId, side)
        host.peerUp(linkId, initiator: true, mtu: side.mtu, transport: "ble")
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        outgoing[peripheral.identifier]?.flush()
    }
}

/// Our connection to a peripheral: we write to its inbox and it notifies us.
final class CentralSide: MeshPeerLink {
    let peripheral: CBPeripheral
    weak var central: CBCentralManager?
    var inbox: CBCharacteristic?
    var outbox: CBCharacteristic?
    var tokenCharacteristic: CBCharacteristic?
    var linkId: String?
    private var pending: [Data] = []

    init(peripheral: CBPeripheral) {
        self.peripheral = peripheral
    }

    var mtu: Int { peripheral.maximumWriteValueLength(for: .withoutResponse) }

    func write(_ chunk: Data) {
        pending.append(chunk)
        flush()
    }

    func flush() {
        guard let inbox else { return }
        while !pending.isEmpty, peripheral.canSendWriteWithoutResponse {
            peripheral.writeValue(pending.removeFirst(), for: inbox, type: .withoutResponse)
        }
    }

    func close() {
        central?.cancelPeripheralConnection(peripheral)
    }
}

// MARK: - Peripheral role

extension BleTransport: CBPeripheralManagerDelegate {
    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        guard peripheral.state == .poweredOn, !stopped else { return }
        let inbox = CBMutableCharacteristic(type: UpMeshBle.inbox, properties: [.writeWithoutResponse], value: nil, permissions: [.writeable])
        let outbox = CBMutableCharacteristic(type: UpMeshBle.outbox, properties: [.notify], value: nil, permissions: [])
        let tokenCharacteristic = CBMutableCharacteristic(type: UpMeshBle.token, properties: [.read], value: token, permissions: [.readable])
        let service = CBMutableService(type: UpMeshBle.service, primary: true)
        service.characteristics = [inbox, outbox, tokenCharacteristic]
        self.outbox = outbox
        peripheral.removeAllServices()
        peripheral.add(service)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        guard error == nil, !stopped else { return }
        // No local name: nothing in the advertisement says who this is.
        peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [UpMeshBle.service]])
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
        guard characteristic.uuid == UpMeshBle.outbox, incoming[central.identifier] == nil, let outbox, let host else { return }
        let side = PeripheralSide(id: UUID().uuidString, central: central, manager: peripheral, outbox: outbox)
        incoming[central.identifier] = side
        host.register(side.id, side)
        host.peerUp(side.id, initiator: false, mtu: side.mtu, transport: "ble")
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
        guard let side = incoming.removeValue(forKey: central.identifier) else { return }
        host?.peerDown(side.id)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for request in requests where request.characteristic.uuid == UpMeshBle.inbox {
            guard let side = incoming[request.central.identifier], let value = request.value else { continue }
            host?.frame(side.id, value)
        }
    }

    func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
        for side in incoming.values { side.flush() }
    }
}

/// A central subscribed to us: it writes to our inbox and we notify it.
final class PeripheralSide: MeshPeerLink {
    let id: String
    let central: CBCentral
    private weak var manager: CBPeripheralManager?
    private let outbox: CBMutableCharacteristic
    private var pending: [Data] = []

    init(id: String, central: CBCentral, manager: CBPeripheralManager, outbox: CBMutableCharacteristic) {
        self.id = id
        self.central = central
        self.manager = manager
        self.outbox = outbox
    }

    var mtu: Int { central.maximumUpdateValueLength }

    func write(_ chunk: Data) {
        pending.append(chunk)
        flush()
    }

    func flush() {
        guard let manager else { return }
        while let first = pending.first {
            guard manager.updateValue(first, for: outbox, onSubscribedCentrals: [central]) else { return }
            pending.removeFirst()
        }
    }

    /// A whole frame of type "handshake" with nothing in it: no open or handshaking link accepts it.
    static let reset = Data([0x00, 0x01])

    func close() {
        // A peripheral cannot drop a central. It sends the one frame no link accepts: the
        // central's link closes ("bad_frame" or "handshake_failed"), drops the connection
        // and the two phones link again (MS-13: how the radio passes between page and relay).
        pending.removeAll()
        _ = manager?.updateValue(PeripheralSide.reset, for: outbox, onSubscribedCentrals: [central])
    }
}
