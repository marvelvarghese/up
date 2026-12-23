package com.sourceplane.up.calls;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** "Decline" on the call notification (up-calls CL-4). It opens nothing. */
public class UpCallActionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (UpCallCenter.ACTION_DECLINE.equals(intent.getStringExtra(UpCallCenter.EXTRA_CALL_ACTION))) {
            UpCallCenter.declined(context.getApplicationContext());
        }
    }
}
