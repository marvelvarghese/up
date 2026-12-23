package com.sourceplane.up.calls;

import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * Up's push service (up-calls CL-4): Capacitor's, with one thing added. A
 * data message that says {@code up=call} is a call push: the phone rings
 * through the telecom framework. Everything else goes on as before. The push
 * names nobody; the page learns who is calling from the encrypted offer.
 *
 * Without a Firebase project in the build this service is never called.
 */
public class UpMessagingService extends MessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        if ("call".equals(message.getData().get("up"))) {
            UpCallCenter.incomingFromPush(getApplicationContext());
            return;
        }
        super.onMessageReceived(message);
    }
}
