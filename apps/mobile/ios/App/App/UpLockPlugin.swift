import Capacitor
import Foundation
import LocalAuthentication

/// App lock's native half on iOS (up-safety SF-3): asks the system to confirm
/// it is the phone's owner. Up never sees a face, a fingerprint or the
/// passcode: only yes or no.
///
/// The policy is `.deviceOwnerAuthentication`: Face ID or Touch ID, and the
/// device passcode as the fallback (also when biometrics are locked out or
/// not set up). A phone with no passcode cannot be asked, and says so.
///
/// JS API: available() -> { available, kind }, authenticate({ reason }) -> { ok }.
@objc(UpLockPlugin)
public class UpLockPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UpLockPlugin"
    public let jsName = "UpLock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
    ]

    /// Whether the phone can be asked, and what it will offer first. Never shows a prompt.
    @objc func available(_ call: CAPPluginCall) {
        let context = LAContext()
        var error: NSError?
        let can = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
        var kind = "none"
        if can {
            switch context.biometryType {
            case .faceID: kind = "face"
            case .touchID: kind = "fingerprint"
            default: kind = "passcode"
            }
        }
        call.resolve(["available": can, "kind": kind])
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        let reason = call.getString("reason") ?? "Unlock Up"
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            call.resolve(["ok": false])
            return
        }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, _ in
            // A cancel, a failure and a prompt that could not be shown are all "not a yes".
            call.resolve(["ok": success])
        }
    }
}
