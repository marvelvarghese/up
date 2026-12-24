import AVFoundation
import CallKit
import Capacitor
import Foundation
import PushKit

/// The calls' native half on iOS (up-calls CL-4): PushKit and CallKit, as the
/// page drives them (apps/web-console-next/src/lib/up/calls/native.ts). It
/// owns the system's call screen and where the sound goes; it holds no rule
/// and no key, and it never learns who is calling until the page says so.
///
/// A CALL PUSH MUST BECOME A SYSTEM CALL AT ONCE. iOS ends an app that takes
/// a call push and reports no call, so `UpCallCenter` reports one the moment
/// the push arrives, named "Up": the push says only that a call is ringing.
/// The page names the caller when it has decrypted the offer.
///
/// WHAT THE SYSTEM KEEPS. Calls are left out of the phone's Recents
/// (`includesCallsInRecents = false`), so nothing about them is copied to
/// iCloud or to the person's other Apple devices.
///
/// JS API: voipToken(), reportIncoming({ callId, name, video }),
/// reportOutgoing(...), reportConnected({ callId }), reportEnded({ callId,
/// reason }), pending(), clearPending(), setSpeaker({ on }); events answer,
/// end, mute { muted }, voipToken { token }.
@objc(UpCallsPlugin)
public class UpCallsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UpCallsPlugin"
    public let jsName = "UpCalls"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "voipToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reportIncoming", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reportOutgoing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reportConnected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reportEnded", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSpeaker", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        UpCallCenter.shared.attach(self)
    }

    /// Kept for a listener that is added a moment later: the page may still be starting.
    func emit(_ event: String, _ data: [String: Any] = [:]) {
        notifyListeners(event, data: data, retainUntilConsumed: true)
    }

    @objc func voipToken(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let token = UpCallCenter.shared.token {
                call.resolve(["token": token])
            } else {
                call.resolve(["token": NSNull()])
            }
        }
    }

    @objc func reportIncoming(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? ""
        let video = call.getBool("video") ?? false
        DispatchQueue.main.async {
            UpCallCenter.shared.named(name, video: video)
            call.resolve()
        }
    }

    @objc func reportOutgoing(_ call: CAPPluginCall) {
        // Up draws its own screen for a call it places; there is nothing for the system to show.
        call.resolve()
    }

    @objc func reportConnected(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UpCallCenter.shared.connected()
            call.resolve()
        }
    }

    @objc func reportEnded(_ call: CAPPluginCall) {
        let reason: CXCallEndedReason
        switch call.getString("reason") ?? "ended" {
        case "missed": reason = .unanswered
        case "declined": reason = .declinedElsewhere
        case "elsewhere": reason = .answeredElsewhere
        case "failed": reason = .failed
        default: reason = .remoteEnded
        }
        DispatchQueue.main.async {
            UpCallCenter.shared.finish(reason)
            UpCallCenter.shared.speaker(false)
            call.resolve()
        }
    }

    @objc func pending(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let action = UpCallCenter.shared.takePending() {
                call.resolve(["action": action])
            } else {
                call.resolve(["action": NSNull()])
            }
        }
    }

    @objc func clearPending(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            _ = UpCallCenter.shared.takePending()
            if UpCallCenter.shared.isRinging { UpCallCenter.shared.finish(.unanswered) }
            call.resolve()
        }
    }

    @objc func setSpeaker(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UpCallCenter.shared.speaker(on)
            call.resolve()
        }
    }
}

/// The one system call Up can have, and the PushKit registration. It lives
/// for the whole process, because a call push can start the app with no page:
/// AppDelegate starts it before anything else. Everything here runs on the
/// main queue.
final class UpCallCenter: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = UpCallCenter()

    /// How long a call nobody answers rings before the system's screen is taken down.
    static let ringSeconds: TimeInterval = 45
    /// How long an answered call may wait for the page to connect it.
    static let connectSeconds: TimeInterval = 45

    private(set) var token: String?
    private var registry: PKPushRegistry?
    private var provider: CXProvider?
    private weak var plugin: UpCallsPlugin?
    /// The system call, if there is one.
    private var call: UUID?
    private var answered = false
    private var linked = false
    /// What the person pressed while no page was listening.
    private var pendingAction: String?
    private var timeout: DispatchWorkItem?

    var isRinging: Bool { call != nil && !answered }

    /// Called once, from AppDelegate, as the app starts.
    func start() {
        guard registry == nil else { return }
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = true
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        let provider = CXProvider(configuration: configuration)
        provider.setDelegate(self, queue: .main)
        self.provider = provider

        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        self.registry = registry
    }

    func attach(_ attached: UpCallsPlugin) {
        DispatchQueue.main.async { self.plugin = attached }
    }

    func takePending() -> String? {
        let action = pendingAction
        pendingAction = nil
        return action
    }

    /// The page knows who is calling.
    func named(_ name: String, video: Bool) {
        guard let call = call, let provider = provider else { return }
        let update = CXCallUpdate()
        update.localizedCallerName = name.isEmpty ? "Up" : name
        update.hasVideo = video
        provider.reportCall(with: call, updated: update)
    }

    /// The page has the call connected.
    func connected() {
        guard call != nil, answered else { return }
        linked = true
        cancelTimeout()
    }

    /// The call is over, as the page or a time limit says.
    func finish(_ reason: CXCallEndedReason) {
        guard let ended = call else { return }
        clear()
        provider?.reportCall(with: ended, endedAt: nil, reason: reason)
    }

    /// The loudspeaker, or back to the earpiece (or whatever is plugged in).
    func speaker(_ on: Bool) {
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
    }

    private func clear() {
        call = nil
        answered = false
        linked = false
        cancelTimeout()
    }

    private func cancelTimeout() {
        timeout?.cancel()
        timeout = nil
    }

    private func arm(_ seconds: TimeInterval, _ reason: CXCallEndedReason, for id: UUID) {
        cancelTimeout()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.call == id else { return }
            self.finish(reason)
        }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    // PushKit

    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        token = hex
        plugin?.emit("voipToken", ["token": hex])
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        token = nil
    }

    func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        guard type == .voIP, let provider = provider else {
            completion()
            return
        }
        // Every call push must be reported, even one that arrives during a call.
        let id = UUID()
        let busy = call != nil
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: "Up")
        update.localizedCallerName = "Up"
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
            DispatchQueue.main.async {
                defer { completion() }
                guard let self = self, error == nil else { return }
                if busy || self.call != nil {
                    // The call already on the system's screen is the one the page is ringing.
                    provider.reportCall(with: id, endedAt: nil, reason: .unanswered)
                    return
                }
                self.call = id
                self.answered = false
                self.linked = false
                self.pendingAction = nil
                self.arm(UpCallCenter.ringSeconds, .unanswered, for: id)
            }
        }
    }

    // CallKit

    func providerDidReset(_ provider: CXProvider) {
        clear()
        pendingAction = nil
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard action.callUUID == call else {
            action.fail()
            return
        }
        answered = true
        if let plugin = plugin {
            plugin.emit("answer")
        } else {
            pendingAction = "answer"
        }
        // The page connects the call; it has this long, or the call is ended as failed.
        arm(UpCallCenter.connectSeconds, .failed, for: action.callUUID)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard action.callUUID == call else {
            action.fulfill()
            return
        }
        let wasRinging = !answered
        clear()
        if let plugin = plugin {
            plugin.emit("end")
        } else if wasRinging {
            pendingAction = "decline"
        }
        speaker(false)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        if action.callUUID == call {
            plugin?.emit("mute", ["muted": action.isMuted])
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        action.fulfill()
    }
}
