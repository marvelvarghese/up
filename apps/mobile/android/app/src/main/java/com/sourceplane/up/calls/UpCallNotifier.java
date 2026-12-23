package com.sourceplane.up.calls;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import com.sourceplane.up.MainActivity;
import com.sourceplane.up.R;

/**
 * The incoming-call notification (up-calls CL-4): the system's call layout on
 * Android 12 and later, two plain buttons before. It rings with the phone's
 * own ringtone, shows over the lock screen, and goes by itself when the call
 * stops ringing. "Answer" opens Up, because the call is carried by the page;
 * "Decline" does not.
 */
final class UpCallNotifier {
    private static final String CHANNEL = "up-calls";
    private static final int ID = 4101;

    private UpCallNotifier() {}

    private static PendingIntent activity(Context app, String action, int request) {
        Intent intent = new Intent(app, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(UpCallCenter.EXTRA_CALL_ACTION, action);
        return PendingIntent.getActivity(app, request, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent decline(Context app) {
        Intent intent = new Intent(app, UpCallActionReceiver.class).putExtra(UpCallCenter.EXTRA_CALL_ACTION, UpCallCenter.ACTION_DECLINE);
        return PendingIntent.getBroadcast(app, 3, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** {@code name}: who is calling, once the page knows; null before. */
    static void showIncoming(Context app, String name) {
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, app.getString(R.string.calls_channel), NotificationManager.IMPORTANCE_HIGH);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        channel.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        manager.createNotificationChannel(channel);

        String who = name == null || name.isEmpty() ? app.getString(R.string.app_name) : name;
        PendingIntent open = activity(app, UpCallCenter.ACTION_OPEN, 1);
        PendingIntent answer = activity(app, UpCallCenter.ACTION_ANSWER, 2);
        PendingIntent decline = decline(app);
        Notification.Builder builder = new Notification.Builder(app, CHANNEL)
            .setSmallIcon(app.getApplicationInfo().icon)
            .setContentTitle(who)
            .setContentText(app.getString(R.string.calls_incoming))
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .setFullScreenIntent(open, true)
            .setTimeoutAfter(UpCallCenter.RING_MS);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Person caller = new Person.Builder().setName(who).setImportant(true).build();
            builder.setStyle(Notification.CallStyle.forIncomingCall(caller, decline, answer));
        } else {
            builder.addAction(new Notification.Action.Builder((Icon) null, app.getString(R.string.calls_decline), decline).build());
            builder.addAction(new Notification.Action.Builder((Icon) null, app.getString(R.string.calls_answer), answer).build());
        }
        try {
            manager.notify(ID, builder.build());
        } catch (RuntimeException refused) {
            // Notifications are off for Up: a call cannot ring while the app is closed.
        }
    }

    static void cancel(Context app) {
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(ID);
    }

    /** Bring Up forward. The system may refuse when Up has nothing on screen; the notification's own buttons always can. */
    static void openApp(Context app) {
        try {
            activity(app, UpCallCenter.ACTION_OPEN, 4).send();
        } catch (PendingIntent.CanceledException | RuntimeException refused) {
            // The person opens Up themselves; the call is accepted when the page starts.
        }
    }
}
