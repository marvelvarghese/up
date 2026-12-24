package com.sourceplane.up.calls;

import android.content.ComponentName;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;

/**
 * The one call the system knows about on Android (up-calls CL-4), between the
 * push that announces it, the telecom framework, the call notification and
 * the page.
 *
 * A call push says only that a call is ringing: it names nobody. So the
 * system's call is first shown as "Up". The page, once it runs and has
 * opened the encrypted offer, reports the call ({@link UpCallsPlugin}), and
 * the name is filled in. What the person presses before the page listens is
 * kept as {@code pendingAction} and asked for by the page when it starts.
 *
 * Every rule of a call (who may call, the fingerprint check, when it ends) is
 * in the page. Nothing here opens an envelope or knows a key.
 */
final class UpCallCenter {
    static final String EXTRA_CALL_ACTION = "com.sourceplane.up.CALL_ACTION";
    static final String ACTION_OPEN = "open";
    static final String ACTION_ANSWER = "answer";
    static final String ACTION_DECLINE = "decline";
    /** A call nobody answered and the page never claimed stops ringing after this long. */
    static final long RING_MS = 45_000L;
    private static final String ACCOUNT_ID = "up-calls";

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static UpConnection connection;
    private static String pendingAction;
    private static boolean ringing;
    private static UpCallsPlugin plugin;
    private static Runnable ringTimeout;

    private UpCallCenter() {}

    static synchronized void attach(UpCallsPlugin attached) {
        plugin = attached;
    }

    static synchronized void detach(UpCallsPlugin detached) {
        if (plugin == detached) plugin = null;
    }

    static PhoneAccountHandle account(Context app) {
        return new PhoneAccountHandle(new ComponentName(app, UpCallConnectionService.class), ACCOUNT_ID);
    }

    /** A call push arrived: ring through the telecom framework, or with the notification alone if it refuses. */
    static void incomingFromPush(Context context) {
        final Context app = context.getApplicationContext();
        synchronized (UpCallCenter.class) {
            if (ringing || connection != null) return;
            ringing = true;
            pendingAction = null;
        }
        try {
            TelecomManager telecom = (TelecomManager) app.getSystemService(Context.TELECOM_SERVICE);
            PhoneAccountHandle handle = account(app);
            telecom.registerPhoneAccount(
                PhoneAccount.builder(handle, "Up").setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED).build());
            Bundle extras = new Bundle();
            extras.putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, Uri.fromParts("sip", "up", null));
            telecom.addNewIncomingCall(handle, extras);
        } catch (RuntimeException refused) {
            // No telecom on this device, or the permission was taken away: the notification still rings.
            UpCallNotifier.showIncoming(app, null);
        }
        synchronized (UpCallCenter.class) {
            ringTimeout = () -> finish(app, DisconnectCause.MISSED);
            MAIN.postDelayed(ringTimeout, RING_MS);
        }
    }

    static synchronized void created(UpConnection created) {
        connection = created;
    }

    /** The telecom framework could not make the call: ring with the notification alone. */
    static void telecomFailed(Context app) {
        UpCallNotifier.showIncoming(app, null);
    }

    static synchronized boolean isRinging() {
        return ringing;
    }

    /** The page knows who is calling now. */
    static void named(Context app, String name) {
        UpConnection current;
        boolean stillRinging;
        synchronized (UpCallCenter.class) {
            current = connection;
            stillRinging = ringing;
        }
        if (current != null) current.setCallerDisplayName(name, TelecomManager.PRESENTATION_ALLOWED);
        if (stillRinging) UpCallNotifier.showIncoming(app, name);
    }

    /** The person answered: on the notification, or on something the system offers (a headset, a watch). */
    static void answered(Context app) {
        UpConnection current;
        UpCallsPlugin listening;
        synchronized (UpCallCenter.class) {
            if (!ringing && connection == null) return;
            ringing = false;
            current = connection;
            listening = plugin;
            if (listening == null) pendingAction = ACTION_ANSWER;
            cancelTimeout();
        }
        UpCallNotifier.cancel(app);
        if (current != null) current.setActive();
        if (listening != null) listening.emit("answer");
    }

    /** The person declined, or ended the call from the system's side. */
    static void declined(Context app) {
        UpCallsPlugin listening;
        synchronized (UpCallCenter.class) {
            listening = plugin;
            if (listening == null && ringing) pendingAction = ACTION_DECLINE;
        }
        finish(app, DisconnectCause.REJECTED);
        if (listening != null) listening.emit("end");
    }

    /** The page says the call is connected. */
    static void connected(Context app) {
        UpConnection current;
        synchronized (UpCallCenter.class) {
            ringing = false;
            current = connection;
            cancelTimeout();
        }
        UpCallNotifier.cancel(app);
        if (current != null) current.setActive();
    }

    /** The call is over, for whatever reason: the system's call and the notification go. */
    static void finish(Context app, int cause) {
        UpConnection current;
        synchronized (UpCallCenter.class) {
            current = connection;
            connection = null;
            ringing = false;
            cancelTimeout();
        }
        UpCallNotifier.cancel(app);
        if (current != null) {
            current.setDisconnected(new DisconnectCause(cause));
            current.destroy();
        }
    }

    /** What was pressed before the page listened; asked once. */
    static synchronized String takePending() {
        String action = pendingAction;
        pendingAction = null;
        return action;
    }

    static synchronized UpConnection current() {
        return connection;
    }

    private static void cancelTimeout() {
        if (ringTimeout != null) MAIN.removeCallbacks(ringTimeout);
        ringTimeout = null;
    }
}
