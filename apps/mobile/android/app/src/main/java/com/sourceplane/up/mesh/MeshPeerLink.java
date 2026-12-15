package com.sourceplane.up.mesh;

/** A link to one peer, whatever carries it (TCP, Bluetooth LE). */
interface MeshPeerLink {
    int mtu();

    void write(byte[] chunk);

    void close();
}

/** What a transport reports to the plugin. */
interface MeshHost {
    void register(String id, MeshPeerLink link);

    void peerUp(String id, boolean initiator, int mtu, String transport);

    void frame(String id, byte[] chunk);

    void peerDown(String id);
}
