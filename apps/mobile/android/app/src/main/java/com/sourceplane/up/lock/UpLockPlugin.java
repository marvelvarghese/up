package com.sourceplane.up.lock;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * App lock's native half on Android (up-safety SF-3): asks the system to
 * confirm it is the phone's owner. Up never sees a fingerprint, a face or the
 * screen lock: only yes or no.
 *
 * Android 11 and later: the system's biometric prompt, allowing the device
 * credential (PIN, pattern, password) as the fallback. Android 8 to 10: the
 * system's "confirm your screen lock" screen, which offers the same.
 *
 * JS API: available() -> { available, kind }, authenticate({ reason }) -> { ok }.
 *
 * Screen security (up-safety SF-4): FLAG_SECURE on the app's window keeps Up
 * out of screenshots and screen recordings and blanks its card in the recents
 * screen. On unless the person turned it off; the choice is kept here, in the
 * app's own preferences, and applied when the plugin loads, before the page
 * has drawn anything.
 *
 * JS API: getScreenSecurity() -> { on }, setScreenSecurity({ on }) -> { on }.
 */
@CapacitorPlugin(name = "UpLock")
public class UpLockPlugin extends Plugin {

    private static final String PREFS = "up_safety";
    private static final String SCREEN_SECURITY = "screen_security";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** On by default: absent means on. */
    private boolean screenSecurityOn() {
        return prefs().getBoolean(SCREEN_SECURITY, true);
    }

    private void applyScreenSecurity(final boolean on) {
        final Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        });
    }

    @Override
    public void load() {
        applyScreenSecurity(screenSecurityOn());
    }

    @PluginMethod
    public void getScreenSecurity(PluginCall call) {
        JSObject out = new JSObject();
        out.put("on", screenSecurityOn());
        call.resolve(out);
    }

    @PluginMethod
    public void setScreenSecurity(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        prefs().edit().putBoolean(SCREEN_SECURITY, on).apply();
        applyScreenSecurity(on);
        JSObject out = new JSObject();
        out.put("on", on);
        call.resolve(out);
    }

    private KeyguardManager keyguard() {
        return (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
    }

    /** Whether the phone has a screen lock the prompt can use, and what it will offer first. Never shows a prompt. */
    @PluginMethod
    public void available(PluginCall call) {
        JSObject out = new JSObject();
        KeyguardManager km = keyguard();
        boolean secure = km != null && km.isDeviceSecure();
        out.put("available", secure);
        String kind = "none";
        if (secure) {
            PackageManager pm = getContext().getPackageManager();
            if (pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)) kind = "fingerprint";
            else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && pm.hasSystemFeature(PackageManager.FEATURE_FACE)) kind = "face";
            else kind = "passcode";
        }
        out.put("kind", kind);
        call.resolve(out);
    }

    @PluginMethod
    public void authenticate(final PluginCall call) {
        String reason = call.getString("reason", "Unlock Up");
        KeyguardManager km = keyguard();
        if (km == null || !km.isDeviceSecure()) {
            answer(call, false);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            promptWithBiometrics(call, reason);
            return;
        }
        // Android 8 to 10: the system's own confirmation screen.
        Intent intent = km.createConfirmDeviceCredentialIntent("Up", reason);
        if (intent == null) {
            answer(call, false);
            return;
        }
        startActivityForResult(call, intent, "credentialConfirmed");
    }

    @ActivityCallback
    private void credentialConfirmed(PluginCall call, ActivityResult result) {
        if (call == null) return;
        answer(call, result != null && result.getResultCode() == Activity.RESULT_OK);
    }

    private void promptWithBiometrics(final PluginCall call, final String reason) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            answer(call, false);
            return;
        }
        final Activity activity = getActivity();
        if (activity == null) {
            answer(call, false);
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    BiometricPrompt prompt = new BiometricPrompt.Builder(activity)
                        .setTitle("Up")
                        .setDescription(reason)
                        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                        .build();
                    prompt.authenticate(new CancellationSignal(), activity.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                        private boolean answered = false;

                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            if (answered) return;
                            answered = true;
                            answer(call, true);
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, CharSequence errString) {
                            // Cancelled, locked out, or no prompt could be shown: not a yes.
                            if (answered) return;
                            answered = true;
                            answer(call, false);
                        }
                        // onAuthenticationFailed: one wrong try; the prompt stays up and the person tries again.
                    });
                } catch (Exception e) {
                    answer(call, false);
                }
            }
        });
    }

    private void answer(PluginCall call, boolean ok) {
        JSObject out = new JSObject();
        out.put("ok", ok);
        call.resolve(out);
    }
}
