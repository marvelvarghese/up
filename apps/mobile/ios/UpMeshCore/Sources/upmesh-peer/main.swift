import Foundation
import UpMeshCore

// A Swift relay on stdin/stdout, for the interop test in packages/mesh
// (native-relay.test.ts): one JSON object per line each way.
//
// In:  {"op":"config", "kit":{…RelayKit}, "now":ms?}
//      {"op":"now", "now":ms}
//      {"op":"peerUp", "peer", "initiator", "mtu"}   {"op":"peerDown", "peer"}
//      {"op":"frame", "peer", "data":base64}         {"op":"tick"}
//      {"op":"adopt", "held":[{"packet":base64, "storedAt":ms}], "seen":[base64]}
//      {"op":"takeBack"}   {"op":"clear"}   {"op":"sync"}
// Out: {"ev":"send", "peer", "data"}   {"ev":"disconnect", "peer"}
//      {"ev":"open", "peer", "device"} {"ev":"closed", "peer", "reason"}
//      {"ev":"delivered", "id":hex}
//      {"ev":"takeBack", "held":[{"packet","storedAt"}], "delivered":[base64]}
//      {"ev":"synced", "held":n}   {"ev":"error", "message"}

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
    print(line)
}

var clock: Int64? = nil
func now() -> Int64 { clock ?? Int64(Date().timeIntervalSince1970 * 1000) }
var relay: MeshRelay?

while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let op = msg["op"] as? String
    else { emit(["ev": "error", "message": "bad line"]); continue }
    switch op {
    case "config":
        if let n = msg["now"] as? NSNumber { clock = n.int64Value }
        do {
            let kitData = try JSONSerialization.data(withJSONObject: msg["kit"] ?? [:])
            let kit = try JSONDecoder().decode(RelayKit.self, from: kitData)
            let r = try MeshRelay(kit: kit, now: now) { peer, chunk in
                emit(["ev": "send", "peer": peer, "data": MeshBytes.toBase64(chunk)])
            }
            r.onDisconnect = { emit(["ev": "disconnect", "peer": $0]) }
            r.onPeerOpen = { emit(["ev": "open", "peer": $0, "device": $1.device]) }
            r.onPeerClosed = { emit(["ev": "closed", "peer": $0, "reason": $1.name]) }
            r.onDelivered = { emit(["ev": "delivered", "id": MeshBytes.hex($0.id)]) }
            relay = r
            emit(["ev": "configured"])
        } catch {
            emit(["ev": "error", "message": "\(error)"])
        }
    case "now":
        if let n = msg["now"] as? NSNumber { clock = n.int64Value }
    case "peerUp":
        relay?.peerUp(msg["peer"] as? String ?? "", initiator: msg["initiator"] as? Bool ?? false, mtu: (msg["mtu"] as? NSNumber)?.intValue ?? 512)
    case "peerDown":
        relay?.peerDown(msg["peer"] as? String ?? "")
    case "frame":
        if let peer = msg["peer"] as? String, let b64 = msg["data"] as? String, let bytes = MeshBytes.fromBase64(b64) {
            relay?.frame(peer, bytes)
        }
    case "tick":
        relay?.tick()
    case "adopt":
        let held = (msg["held"] as? [[String: Any]] ?? []).compactMap { h -> HeldPacket? in
            guard let b64 = h["packet"] as? String, let bytes = MeshBytes.fromBase64(b64), let p = try? MeshPacket.decode(bytes) else { return nil }
            return HeldPacket(packet: p, storedAt: (h["storedAt"] as? NSNumber)?.int64Value ?? now(), source: nil)
        }
        let seen = (msg["seen"] as? [String] ?? []).compactMap { MeshBytes.fromBase64($0) }
        relay?.adopt(held: held, seen: seen)
    case "takeBack":
        let back = relay?.takeBack()
        emit([
            "ev": "takeBack",
            "held": (back?.held ?? []).map { ["packet": MeshBytes.toBase64((try? $0.packet.encode()) ?? []), "storedAt": $0.storedAt] },
            "delivered": (back?.delivered ?? []).map { MeshBytes.toBase64((try? $0.encode()) ?? []) },
        ])
    case "clear":
        relay?.clear()
    case "sync":
        emit(["ev": "synced", "held": relay?.held.packets ?? 0])
    default:
        emit(["ev": "error", "message": "unknown op \(op)"])
    }
}
