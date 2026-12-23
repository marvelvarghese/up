package com.sourceplane.up;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.sourceplane.up.calls.UpCallsPlugin;
import com.sourceplane.up.lock.UpLockPlugin;
import com.sourceplane.up.mesh.UpMeshPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Up's own plugins, before the bridge starts.
        registerPlugin(UpMeshPlugin.class);
        registerPlugin(UpCallsPlugin.class);
        registerPlugin(UpLockPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        forCall(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        forCall(intent);
    }

    /** Opened from the call notification (up-calls CL-4): show over the lock screen, and pass on what was pressed. */
    private void forCall(Intent intent) {
        if (intent == null || !intent.hasExtra("com.sourceplane.up.CALL_ACTION")) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        UpCallsPlugin.handleIntent(this, intent);
    }
}
