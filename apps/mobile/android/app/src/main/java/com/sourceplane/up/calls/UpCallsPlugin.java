package com.sourceplane.up.calls;

import android.content.Context;
import android.content.Intent;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.telecom.CallAudioState;
import android.telecom.DisconnectCause;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The calls' native half on Android (up-calls CL-4), as the page drives it
 * (apps/web-console-next/src/lib/up/calls/native.ts). It owns the system's
 * view of a call and where the sound goes; it holds no rule and no key.
 *
 * JS API: voipToken() (always null on Android: the FCM token serves calls
 * too), reportIncoming({ callId, name, video }), reportOutgoing(...),
 * reportConnected({ callId }), reportEnded({ callId, reason }), pending(),
 * clearPending(), setSpeaker({ on }); events answer, end, mute { muted }.
 */
@CapacitorPlugin(name = "UpCalls")
public class UpCallsPlugin extends Plugin {

    @Override
    public void load() {
        UpCallCenter.attach(this);
    }

    @Override
    protected void handleOnDestroy() {
        UpCallCenter.detach(this);
    }

    /** Kept for a listener that is added a moment later: the page may still be starting. */
    void emit(String event) {
        notifyListeners(event, new JSObject(), true);
    }

    /** The activity was opened from the call notification. */
    public static void handleIntent(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(UpCallCenter.EXTRA_CALL_ACTION);
        if (action == null) return;
        intent.removeExtra(UpCallCenter.EXTRA_CALL_ACTION);
        if (UpCallCenter.ACTION_ANSWER.equals(action)) UpCallCenter.answered(context.getApplicationContext());
    }

    @PluginMethod
    public void voipToken(PluginCall call) {
        JSObject result = new JSObject();
        result.put("token", JSObject.NULL);
        call.resolve(result);
    }

    @PluginMethod
    public void reportIncoming(PluginCall call) {
        String name = call.getString("name", "");
        UpCallCenter.named(getContext().getApplicationContext(), name == null ? "" : name);
        call.resolve();
    }

    @PluginMethod
    public void reportOutgoing(PluginCall call) {
        // Up draws its own screen for a call it places; there is nothing for the system to show.
        call.resolve();
    }

    @PluginMethod
    public void reportConnected(PluginCall call) {
        UpCallCenter.connected(getContext().getApplicationContext());
        call.resolve();
    }

    @PluginMethod
    public void reportEnded(PluginCall call) {
        String reason = call.getString("reason", "ended");
        int cause = "missed".equals(reason) ? DisconnectCause.MISSED
            : "declined".equals(reason) ? DisconnectCause.REJECTED
            : "failed".equals(reason) ? DisconnectCause.ERROR
            : "elsewhere".equals(reason) ? DisconnectCause.ANSWERED_ELSEWHERE
            : DisconnectCause.REMOTE;
        UpCallCenter.finish(getContext().getApplicationContext(), cause);
        speaker(false);
        call.resolve();
    }

    @PluginMethod
    public void pending(PluginCall call) {
        String action = UpCallCenter.takePending();
        JSObject result = new JSObject();
        result.put("action", action == null ? JSObject.NULL : action);
        call.resolve(result);
    }

    @PluginMethod
    public void clearPending(PluginCall call) {
        UpCallCenter.takePending();
        if (UpCallCenter.isRinging()) UpCallCenter.finish(getContext().getApplicationContext(), DisconnectCause.MISSED);
        call.resolve();
    }

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        speaker(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    /** The loudspeaker, or back to the earpiece (or whatever is plugged in). */
    private void speaker(boolean on) {
        UpConnection connection = UpCallCenter.current();
        if (connection != null) {
            connection.setAudioRoute(on ? CallAudioState.ROUTE_SPEAKER : CallAudioState.ROUTE_WIRED_OR_EARPIECE);
            return;
        }
        AudioManager audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (!on) {
                    audio.clearCommunicationDevice();
                    return;
                }
                for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                    if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                        audio.setCommunicationDevice(device);
                        return;
                    }
                }
            } else {
                audio.setSpeakerphoneOn(on);
            }
        } catch (RuntimeException refused) {
            // The system keeps its own route.
        }
    }
}
