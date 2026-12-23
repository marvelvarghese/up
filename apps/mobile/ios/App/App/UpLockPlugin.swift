import Capacitor
import Foundation
import LocalAuthentication
import UIKit

/// App lock's native half on iOS (up-safety SF-3): asks the system to confirm
/// it is the phone's owner. Up never sees a face, a fingerprint or the
/// passcode: only yes or no.
///
/// The policy is `.deviceOwnerAuthentication`: Face ID or Touch ID, and the
/// device passcode as the fallback (also when biometrics are locked out or
/// not set up). A phone with no passcode cannot be asked, and says so.
///
/// JS API: available() -> { available, kind }, authenticate({ reason }) -> { ok }.
///
/// Screen security (up-safety SF-4): while Up is not the active app a plain
/// cover in Up's colour sits over the page, so the app switcher's picture of
/// Up shows no chat. iOS gives an app no way to refuse a screenshot; this
/// covers the switcher only. On unless the person turned it off; the choice
/// is kept in UserDefaults and read here, not in the page.
///
/// JS API: getScreenSecurity() -> { on }, setScreenSecurity({ on }) -> { on }.
@objc(UpLockPlugin)
public class UpLockPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UpLockPlugin"
    public let jsName = "UpLock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getScreenSecurity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setScreenSecurity", returnType: CAPPluginReturnPromise),
    ]

    private static let screenSecurityKey = "up.safety.screenSecurity"
    private var cover: UIView?

    /// On by default: absent means on.
    private var screenSecurityOn: Bool {
        UserDefaults.standard.object(forKey: UpLockPlugin.screenSecurityKey) as? Bool ?? true
    }

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(appWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    /// Up is leaving the front: cover the page before iOS takes the switcher's picture.
    @objc private func appWillResignActive() {
        guard screenSecurityOn else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.cover == nil, let host = self.bridge?.viewController?.view else { return }
            let view = UIView(frame: host.bounds)
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            // Up's petrol accent, as the launch screen.
            view.backgroundColor = UIColor(red: 10.0 / 255.0, green: 110.0 / 255.0, blue: 117.0 / 255.0, alpha: 1)
            view.isUserInteractionEnabled = false
            host.addSubview(view)
            self.cover = view
        }
    }

    @objc private func appDidBecomeActive() {
        DispatchQueue.main.async { [weak self] in
            self?.cover?.removeFromSuperview()
            self?.cover = nil
        }
    }

    @objc func getScreenSecurity(_ call: CAPPluginCall) {
        call.resolve(["on": screenSecurityOn])
    }

    @objc func setScreenSecurity(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? true
        UserDefaults.standard.set(on, forKey: UpLockPlugin.screenSecurityKey)
        if !on { appDidBecomeActive() }
        call.resolve(["on": on])
    }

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
