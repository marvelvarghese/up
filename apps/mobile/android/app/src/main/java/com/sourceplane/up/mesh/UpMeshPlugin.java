package com.sourceplane.up.mesh;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The mesh's native half on Android (up-mesh MS-6, design decision 1): it
 * moves bytes and reports peers, and holds no rule. Routing, the Noise
 * handshake, credentials, dedupe and fragments are in packages/mesh.
 *
 * LAN transport: NSD (mDNS) advertises and discovers {@code _up-mesh._tcp}
 * under a random instance name (never a device id; a new one each start).
 * Of two phones that see each other, the one whose name sorts lower connects
 * (and starts the Noise handshake); the other accepts. On a TCP connection
 * each chunk travels as {@code length u16 (BE) | chunk}.
 */
@CapacitorPlugin(name = "UpMesh")
public class UpMeshPlugin extends Plugin {
    static final String SERVICE_TYPE = "_up-mesh._tcp";
    static final int LAN_MTU = 8192;

    private final Map<String, LanPeer> peers = new ConcurrentHashMap<>();
    private final Set<String> dialled = ConcurrentHashMap.newKeySet();
    private final ArrayDeque<NsdServiceInfo> toResolve = new ArrayDeque<>();
    private boolean resolving = false;
    private ExecutorService io;
    private ServerSocket server;
    private NsdManager nsd;
    private NsdManager.RegistrationListener registration;
    private NsdManager.DiscoveryListener discovery;
    private WifiManager.MulticastLock multicast;
    private String myName = "";

    @PluginMethod
    public void start(PluginCall call) {
        stopAll();
        try {
            io = Executors.newCachedThreadPool();
            myName = randomName();
            Context context = getContext();
            WifiManager wifi = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                multicast = wifi.createMulticastLock("up-mesh");
                multicast.setReferenceCounted(false);
                multicast.acquire();
            }
            server = new ServerSocket(0);
            final ServerSocket listening = server;
            io.execute(() -> acceptLoop(listening));

            nsd = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
            NsdServiceInfo info = new NsdServiceInfo();
            info.setServiceName(myName);
            info.setServiceType(SERVICE_TYPE);
            info.setPort(listening.getLocalPort());
            registration = new NsdManager.RegistrationListener() {
                @Override public void onServiceRegistered(NsdServiceInfo s) { myName = s.getServiceName(); }
                @Override public void onRegistrationFailed(NsdServiceInfo s, int code) { error("could not advertise: " + code); }
                @Override public void onServiceUnregistered(NsdServiceInfo s) {}
                @Override public void onUnregistrationFailed(NsdServiceInfo s, int code) {}
            };
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);

            discovery = new NsdManager.DiscoveryListener() {
                @Override public void onStartDiscoveryFailed(String t, int code) { error("could not discover: " + code); }
                @Override public void onStopDiscoveryFailed(String t, int code) {}
                @Override public void onDiscoveryStarted(String t) {}
                @Override public void onDiscoveryStopped(String t) {}
                @Override public void onServiceFound(NsdServiceInfo s) { consider(s); }
                @Override public void onServiceLost(NsdServiceInfo s) {}
            };
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery);

            JSObject result = new JSObject();
            result.put("transports", new JSArray().put("lan"));
            call.resolve(result);
        } catch (IOException e) {
            stopAll();
            call.reject("The mesh could not start: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopAll();
        call.resolve();
    }

    @PluginMethod
    public void send(PluginCall call) {
        String peer = call.getString("peer");
        String data = call.getString("data");
        if (peer == null || data == null) {
            call.reject("send needs a peer and base64 data");
            return;
        }
        LanPeer p = peers.get(peer);
        if (p == null) {
            call.reject("no such peer");
            return;
        }
        byte[] bytes = Base64.decode(data, Base64.DEFAULT);
        if (bytes.length > LAN_MTU) {
            call.reject("chunk larger than the MTU");
            return;
        }
        p.write(bytes);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
    }

    // Discovery: the lower name dials. NSD resolves one service at a time on older Androids.
    private synchronized void consider(NsdServiceInfo s) {
        String name = s.getServiceName();
        if (name == null || name.equals(myName) || myName.compareTo(name) >= 0 || !dialled.add(name)) return;
        toResolve.add(s);
        resolveNext();
    }

    private synchronized void resolveNext() {
        if (resolving || nsd == null) return;
        NsdServiceInfo next = toResolve.poll();
        if (next == null) return;
        resolving = true;
        nsd.resolveService(next, new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo s, int code) {
                dialled.remove(s.getServiceName());
                done();
            }
            @Override public void onServiceResolved(NsdServiceInfo s) {
                final String name = s.getServiceName();
                final InetSocketAddress address = new InetSocketAddress(s.getHost(), s.getPort());
                ExecutorService pool = io;
                if (pool != null) pool.execute(() -> dial(name, address));
                done();
            }
            private void done() {
                synchronized (UpMeshPlugin.this) { resolving = false; }
                resolveNext();
            }
        });
    }

    private void dial(String name, InetSocketAddress address) {
        try {
            Socket socket = new Socket();
            socket.connect(address, 5000);
            adopt(socket, true, name);
        } catch (IOException e) {
            dialled.remove(name);
        }
    }

    private void acceptLoop(ServerSocket listening) {
        while (!listening.isClosed()) {
            try {
                adopt(listening.accept(), false, null);
            } catch (IOException e) {
                return;
            }
        }
    }

    private void adopt(Socket socket, boolean initiator, String remoteName) {
        final String id = UUID.randomUUID().toString();
        final LanPeer peer = new LanPeer(socket);
        peers.put(id, peer);
        JSObject up = new JSObject();
        up.put("peer", id);
        up.put("initiator", initiator);
        up.put("mtu", LAN_MTU);
        up.put("transport", "lan");
        notifyListeners("peerUp", up);
        ExecutorService pool = io;
        if (pool == null) { peer.close(); return; }
        pool.execute(() -> {
            try {
                DataInputStream in = new DataInputStream(socket.getInputStream());
                while (true) {
                    int length = in.readUnsignedShort();
                    if (length <= 0 || length > LAN_MTU) break;
                    byte[] chunk = new byte[length];
                    in.readFully(chunk);
                    JSObject frame = new JSObject();
                    frame.put("peer", id);
                    frame.put("data", Base64.encodeToString(chunk, Base64.NO_WRAP));
                    notifyListeners("frame", frame);
                }
            } catch (IOException ignored) {
                // the link ended
            } finally {
                peer.close();
                peers.remove(id);
                if (remoteName != null) dialled.remove(remoteName);
                JSObject down = new JSObject();
                down.put("peer", id);
                notifyListeners("peerDown", down);
            }
        });
    }

    private synchronized void stopAll() {
        try {
            if (nsd != null && discovery != null) nsd.stopServiceDiscovery(discovery);
        } catch (IllegalArgumentException ignored) {}
        try {
            if (nsd != null && registration != null) nsd.unregisterService(registration);
        } catch (IllegalArgumentException ignored) {}
        discovery = null;
        registration = null;
        nsd = null;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {}
        server = null;
        for (LanPeer p : peers.values()) p.close();
        peers.clear();
        dialled.clear();
        toResolve.clear();
        resolving = false;
        if (io != null) io.shutdownNow();
        io = null;
        if (multicast != null && multicast.isHeld()) multicast.release();
        multicast = null;
    }

    private void error(String message) {
        JSObject e = new JSObject();
        e.put("message", message);
        notifyListeners("error", e);
    }

    static String randomName() {
        byte[] bytes = new byte[8];
        new SecureRandom().nextBytes(bytes);
        StringBuilder s = new StringBuilder("up-");
        for (byte b : bytes) s.append(String.format("%02x", b));
        return s.toString();
    }

    /** One TCP link: writes are serialised; reads run on the plugin's pool. */
    static final class LanPeer {
        private final Socket socket;
        private final DataOutputStream out;

        LanPeer(Socket socket) {
            this.socket = socket;
            DataOutputStream stream = null;
            try {
                socket.setTcpNoDelay(true);
                stream = new DataOutputStream(socket.getOutputStream());
            } catch (IOException ignored) {}
            this.out = stream;
        }

        synchronized void write(byte[] chunk) {
            if (out == null) return;
            try {
                out.writeShort(chunk.length);
                out.write(chunk);
                out.flush();
            } catch (IOException e) {
                close();
            }
        }

        void close() {
            try {
                socket.close();
            } catch (IOException ignored) {}
        }
    }
}
