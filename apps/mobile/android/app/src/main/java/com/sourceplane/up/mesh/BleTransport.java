package com.sourceplane.up.mesh;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.ParcelUuid;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The mesh's Bluetooth LE transport on Android (up-mesh MS-7), the same
 * protocol as iOS's BleTransport.swift: one GATT service, every phone both a
 * peripheral (GATT server, advertising) and a central (scanning, GATT client).
 *
 * <pre>
 *   inbox   write without response   central → peripheral chunks
 *   outbox  notify                   peripheral → central chunks
 *   token   read                     8 random bytes, new each start
 * </pre>
 *
 * The central with the LOWER token keeps a pair's link and starts the Noise
 * handshake; the other lets go. Android runs one GATT operation at a time per
 * connection, so writes wait for {@code onCharacteristicWrite} and
 * notifications for {@code onNotificationSent}. Every callback is handed to
 * one thread, so no state here is touched concurrently.
 */
@SuppressLint("MissingPermission") // the plugin checks the runtime permissions before start()
final class BleTransport {
    static final UUID SERVICE = UUID.fromString("8a3e0001-5c6b-4f1e-9d2a-7c1b3e5f0a01");
    static final UUID INBOX = UUID.fromString("8a3e0002-5c6b-4f1e-9d2a-7c1b3e5f0a01");
    static final UUID OUTBOX = UUID.fromString("8a3e0003-5c6b-4f1e-9d2a-7c1b3e5f0a01");
    static final UUID TOKEN = UUID.fromString("8a3e0004-5c6b-4f1e-9d2a-7c1b3e5f0a01");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    /** The largest ATT MTU we ask for; a chunk is this less 3 bytes of ATT header. */
    static final int WANTED_MTU = 517;

    private final Context context;
    private final MeshHost host;
    private final byte[] token = new byte[8];
    private final HandlerThread thread = new HandlerThread("up-mesh-ble");
    private final Handler handler;
    private BluetoothManager manager;
    private BluetoothGattServer server;
    private BluetoothGattCharacteristic serverOutbox;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothLeScanner scanner;
    private boolean stopped = false;
    /** In the background: scan and advertise in the system's low-power modes (MS-11, battery). */
    private boolean lowPower = false;

    /** Central role, by the peripheral's address. */
    private final Map<String, CentralSide> outgoing = new HashMap<>();
    /** Peripheral role, by the central's address. */
    private final Map<String, PeripheralSide> incoming = new HashMap<>();
    private final Map<String, Integer> serverMtu = new HashMap<>();
    private final Set<String> yielded = new HashSet<>();
    /** One notification in flight across the whole server (the characteristic's value is shared). */
    private final ArrayDeque<Object[]> notifications = new ArrayDeque<>();
    private boolean notifying = false;

    BleTransport(Context context, MeshHost host) {
        this.context = context.getApplicationContext();
        this.host = host;
        new SecureRandom().nextBytes(token);
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    void start() {
        handler.post(() -> {
            manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            if (manager == null || manager.getAdapter() == null || !manager.getAdapter().isEnabled()) return;
            startServer();
            startScan();
        });
    }

    /**
     * The battery knob (MS-11): low-latency scanning and advertising while the
     * app is in front, the low-power modes behind. Links stay up either way.
     */
    void setLowPower(boolean on) {
        handler.post(() -> {
            if (stopped || lowPower == on || manager == null) return;
            lowPower = on;
            try {
                if (scanner != null) scanner.stopScan(scanCallback);
            } catch (RuntimeException ignored) {}
            try {
                if (advertiser != null) advertiser.stopAdvertising(advertiseCallback);
            } catch (RuntimeException ignored) {}
            startAdvertising();
            startScan();
        });
    }

    void stop() {
        handler.post(() -> {
            stopped = true;
            try {
                if (scanner != null) scanner.stopScan(scanCallback);
            } catch (RuntimeException ignored) {}
            try {
                if (advertiser != null) advertiser.stopAdvertising(advertiseCallback);
            } catch (RuntimeException ignored) {}
            for (CentralSide side : outgoing.values()) {
                if (side.linkId != null) host.peerDown(side.linkId);
                side.gatt.close();
            }
            for (PeripheralSide side : incoming.values()) host.peerDown(side.id);
            outgoing.clear();
            incoming.clear();
            if (server != null) server.close();
            server = null;
            thread.quitSafely();
        });
    }

    // ---- Peripheral role: GATT server and advertising ----

    private void startServer() {
        server = manager.openGattServer(context, serverCallback);
        if (server == null) return;
        BluetoothGattService service = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        service.addCharacteristic(new BluetoothGattCharacteristic(
            INBOX, BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE, BluetoothGattCharacteristic.PERMISSION_WRITE));
        serverOutbox = new BluetoothGattCharacteristic(OUTBOX, BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0);
        serverOutbox.addDescriptor(new BluetoothGattDescriptor(
            CCCD, BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE));
        service.addCharacteristic(serverOutbox);
        service.addCharacteristic(new BluetoothGattCharacteristic(
            TOKEN, BluetoothGattCharacteristic.PROPERTY_READ, BluetoothGattCharacteristic.PERMISSION_READ));
        server.addService(service);
        startAdvertising();
    }

    private void startAdvertising() {
        advertiser = manager.getAdapter().getBluetoothLeAdvertiser();
        if (advertiser == null) return;
        AdvertiseSettings settings = new AdvertiseSettings.Builder()
            .setAdvertiseMode(lowPower ? AdvertiseSettings.ADVERTISE_MODE_LOW_POWER : AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(lowPower ? AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM : AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .setConnectable(true)
            .build();
        // No device name: nothing in the advertisement says who this is.
        AdvertiseData data = new AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .addServiceUuid(new ParcelUuid(SERVICE))
            .build();
        advertiser.startAdvertising(settings, data, advertiseCallback);
    }

    private final AdvertiseCallback advertiseCallback = new AdvertiseCallback() {};

    private final BluetoothGattServerCallback serverCallback = new BluetoothGattServerCallback() {
        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            handler.post(() -> {
                if (newState != BluetoothProfile.STATE_DISCONNECTED) return;
                serverMtu.remove(device.getAddress());
                PeripheralSide side = incoming.remove(device.getAddress());
                if (side != null) host.peerDown(side.id);
            });
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int mtu) {
            handler.post(() -> serverMtu.put(device.getAddress(), mtu));
        }

        @Override
        public void onCharacteristicReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattCharacteristic c) {
            handler.post(() -> {
                if (server == null) return;
                if (!TOKEN.equals(c.getUuid()) || offset > token.length) {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null);
                    return;
                }
                server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, Arrays.copyOfRange(token, offset, token.length));
            });
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic c,
                                                 boolean preparedWrite, boolean responseNeeded, int offset, byte[] value) {
            handler.post(() -> {
                if (server == null) return;
                if (responseNeeded) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null);
                PeripheralSide side = incoming.get(device.getAddress());
                if (side != null && INBOX.equals(c.getUuid()) && value != null) host.frame(side.id, value);
            });
        }

        @Override
        public void onDescriptorWriteRequest(BluetoothDevice device, int requestId, BluetoothGattDescriptor d,
                                             boolean preparedWrite, boolean responseNeeded, int offset, byte[] value) {
            handler.post(() -> {
                if (server == null) return;
                if (responseNeeded) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null);
                if (!CCCD.equals(d.getUuid()) || !OUTBOX.equals(d.getCharacteristic().getUuid())) return;
                boolean on = value != null && Arrays.equals(value, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                String address = device.getAddress();
                if (on && !incoming.containsKey(address)) {
                    Integer att = serverMtu.get(address);
                    PeripheralSide side = new PeripheralSide(UUID.randomUUID().toString(), device, (att == null ? 23 : att) - 3);
                    incoming.put(address, side);
                    host.register(side.id, side);
                    host.peerUp(side.id, false, side.mtu, "ble");
                } else if (!on) {
                    PeripheralSide side = incoming.remove(address);
                    if (side != null) host.peerDown(side.id);
                }
            });
        }

        @Override
        public void onNotificationSent(BluetoothDevice device, int status) {
            handler.post(() -> {
                notifying = false;
                pumpNotifications();
            });
        }
    };

    @SuppressWarnings("deprecation") // the pre-API-33 call works on every version we support
    private void pumpNotifications() {
        while (!notifying && server != null && !notifications.isEmpty()) {
            Object[] next = notifications.poll();
            PeripheralSide side = (PeripheralSide) next[0];
            if (!incoming.containsValue(side)) continue;
            serverOutbox.setValue((byte[]) next[1]);
            notifying = server.notifyCharacteristicChanged(side.device, serverOutbox, false);
        }
    }

    final class PeripheralSide implements MeshPeerLink {
        final String id;
        final BluetoothDevice device;
        final int mtu;

        PeripheralSide(String id, BluetoothDevice device, int mtu) {
            this.id = id;
            this.device = device;
            this.mtu = mtu;
        }

        @Override public int mtu() { return mtu; }

        @Override
        public void write(byte[] chunk) {
            handler.post(() -> {
                notifications.add(new Object[] {this, chunk});
                pumpNotifications();
            });
        }

        @Override
        public void close() {
            handler.post(() -> {
                if (server != null) server.cancelConnection(device);
            });
        }
    }

    // ---- Central role: scanning and GATT client ----

    private void startScan() {
        scanner = manager.getAdapter().getBluetoothLeScanner();
        if (scanner == null) return;
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build();
        ScanSettings settings = new ScanSettings.Builder()
            .setScanMode(lowPower ? ScanSettings.SCAN_MODE_LOW_POWER : ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build();
        scanner.startScan(Collections.singletonList(filter), settings, scanCallback);
    }

    private final ScanCallback scanCallback = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            handler.post(() -> consider(result.getDevice()));
        }
    };

    private void consider(BluetoothDevice device) {
        String address = device.getAddress();
        if (stopped || outgoing.containsKey(address) || yielded.contains(address)) return;
        CentralSide side = new CentralSide(device);
        outgoing.put(address, side);
        side.gatt = device.connectGatt(context, false, side, BluetoothDevice.TRANSPORT_LE);
        if (side.gatt == null) outgoing.remove(address);
    }

    final class CentralSide extends BluetoothGattCallback implements MeshPeerLink {
        final BluetoothDevice device;
        BluetoothGatt gatt;
        BluetoothGattCharacteristic inbox;
        BluetoothGattCharacteristic outbox;
        String linkId;
        int mtu = 20;
        private final ArrayDeque<byte[]> pending = new ArrayDeque<>();
        private boolean writing = false;

        CentralSide(BluetoothDevice device) {
            this.device = device;
        }

        @Override public int mtu() { return mtu; }

        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            handler.post(() -> {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    if (!g.requestMtu(WANTED_MTU)) g.discoverServices();
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    drop();
                }
            });
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int att, int status) {
            handler.post(() -> {
                mtu = Math.max(20, att - 3);
                g.discoverServices();
            });
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            handler.post(() -> {
                BluetoothGattService service = g.getService(SERVICE);
                if (service == null) { g.disconnect(); return; }
                inbox = service.getCharacteristic(INBOX);
                outbox = service.getCharacteristic(OUTBOX);
                BluetoothGattCharacteristic t = service.getCharacteristic(TOKEN);
                if (inbox == null || outbox == null || t == null || !g.readCharacteristic(t)) g.disconnect();
            });
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            final byte[] theirs = c.getValue();
            handler.post(() -> afterToken(g, theirs));
        }

        private void afterToken(BluetoothGatt g, byte[] theirs) {
            if (theirs == null || compare(theirs, token) <= 0) {
                // Their token is lower: they keep the link as central. Let go and wait for them.
                String address = device.getAddress();
                yielded.add(address);
                handler.postDelayed(() -> yielded.remove(address), 20_000);
                g.disconnect();
                return;
            }
            enableNotifications(g);
        }

        @SuppressWarnings("deprecation")
        private void enableNotifications(BluetoothGatt g) {
            g.setCharacteristicNotification(outbox, true);
            BluetoothGattDescriptor cccd = outbox.getDescriptor(CCCD);
            if (cccd == null) { g.disconnect(); return; }
            cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            if (!g.writeDescriptor(cccd)) g.disconnect();
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            handler.post(() -> {
                if (status != BluetoothGatt.GATT_SUCCESS) { g.disconnect(); return; }
                if (linkId != null) return;
                linkId = UUID.randomUUID().toString();
                host.register(linkId, this);
                host.peerUp(linkId, true, mtu, "ble");
            });
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            final byte[] value = c.getValue();
            handler.post(() -> {
                if (linkId != null && OUTBOX.equals(c.getUuid()) && value != null) host.frame(linkId, value);
            });
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            handler.post(() -> {
                writing = false;
                pump();
            });
        }

        @Override
        public void write(byte[] chunk) {
            handler.post(() -> {
                pending.add(chunk);
                pump();
            });
        }

        @SuppressWarnings("deprecation")
        private void pump() {
            while (!writing && inbox != null && gatt != null && !pending.isEmpty()) {
                inbox.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE);
                inbox.setValue(pending.peek());
                if (!gatt.writeCharacteristic(inbox)) return; // busy: onCharacteristicWrite resumes
                pending.poll();
                writing = true;
            }
        }

        @Override
        public void close() {
            handler.post(() -> {
                if (gatt != null) gatt.disconnect();
            });
        }

        private void drop() {
            String address = device.getAddress();
            if (outgoing.get(address) != this) return;
            outgoing.remove(address);
            if (linkId != null) host.peerDown(linkId);
            if (gatt != null) gatt.close();
            gatt = null;
        }
    }

    private static int compare(byte[] a, byte[] b) {
        for (int i = 0; i < Math.min(a.length, b.length); i++) {
            int x = a[i] & 0xff;
            int y = b[i] & 0xff;
            if (x != y) return x - y;
        }
        return a.length - b.length;
    }
}
