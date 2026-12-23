package com.sourceplane.up;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.sourceplane.up.lock.UpLockPlugin;
import com.sourceplane.up.mesh.UpMeshPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Up's own plugins, before the bridge starts.
        registerPlugin(UpMeshPlugin.class);
        registerPlugin(UpLockPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
