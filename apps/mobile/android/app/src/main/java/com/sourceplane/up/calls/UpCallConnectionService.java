package com.sourceplane.up.calls;

import android.telecom.Connection;
import android.telecom.ConnectionRequest;
import android.telecom.ConnectionService;
import android.telecom.PhoneAccountHandle;

/** Where the telecom framework asks Up for its call (up-calls CL-4). Bound by the system only. */
public class UpCallConnectionService extends ConnectionService {

    @Override
    public Connection onCreateIncomingConnection(PhoneAccountHandle account, ConnectionRequest request) {
        UpConnection connection = new UpConnection(getApplicationContext());
        connection.setRinging();
        UpCallCenter.created(connection);
        return connection;
    }

    @Override
    public void onCreateIncomingConnectionFailed(PhoneAccountHandle account, ConnectionRequest request) {
        UpCallCenter.telecomFailed(getApplicationContext());
    }
}
