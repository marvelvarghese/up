package com.sourceplane.up.calls;

import android.content.Context;
import android.net.Uri;
import android.telecom.Connection;
import android.telecom.TelecomManager;

/**
 * Up's call as the telecom framework holds it (self-managed: Up draws its own
 * call screen and carries its own media; the system gets to know a call is
 * on, so another app's call and Up's do not talk over each other, and a
 * headset's button works).
 */
final class UpConnection extends Connection {
    private final Context app;

    UpConnection(Context app) {
        this.app = app;
        setConnectionProperties(PROPERTY_SELF_MANAGED);
        setAudioModeIsVoip(true);
        setAddress(Uri.fromParts("sip", "up", null), TelecomManager.PRESENTATION_ALLOWED);
        setCallerDisplayName("Up", TelecomManager.PRESENTATION_ALLOWED);
    }

    @Override
    public void onShowIncomingCallUi() {
        UpCallNotifier.showIncoming(app, null);
    }

    @Override
    public void onAnswer() {
        UpCallCenter.answered(app);
        // The call is carried by the page: bring Up forward so it can take the microphone.
        UpCallNotifier.openApp(app);
    }

    @Override
    public void onReject() {
        UpCallCenter.declined(app);
    }

    @Override
    public void onDisconnect() {
        UpCallCenter.declined(app);
    }

    @Override
    public void onAbort() {
        UpCallCenter.declined(app);
    }
}
