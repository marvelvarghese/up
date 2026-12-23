/**
 * The mesh on this phone (up-mesh MS-6): joins the workspace's mesh through
 * the native plugin, carries outgoing envelopes to nearby phones when the
 * server cannot be reached, and hands envelopes that arrive over it to the
 * messenger exactly as the Mailbox would.
 *
 * What it keeps (sealed in the message store): the Noise link key, made here
 * and never sent anywhere but as its public half; the credential the server
 * signed for it (refreshed when 3 days from expiry); the offline pack
 * (refreshed every 6 hours while online).
 *
 * On iOS (MS-13) the page is suspended soon after Up leaves the screen, so
 * the plugin's native relay stands in for it: the runtime gives it the link
 * key, credential and pack (never a Signal key), and what this phone holds
 * for others when the page is hidden; when Up returns it takes back what the
 * relay held and delivers the envelopes that arrived for this phone.
 */

import type {
  MeshBridgePacket,
  MeshBridgeRequest,
  MeshBridgeResponse,
  MeshCredential,
  OfflinePackResponse,
  ReceivedEnvelope,
  SendMessageRequest,
  SentEnvelope,
} from "@saas/contracts/messaging";
import { MESH_BRIDGE_LIMITS, meshEnvelopeSigningText } from "@saas/contracts/messaging";
import {
  type MeshCrypto,
  MeshNode,
  MeshTrust,
  PacketKind,
  base64ToBytes,
  bytesToBase64,
  decodePacket,
  encodePacket,
  hex,
  recipientHint,
  utcDay,
} from "@saas/mesh";
import type { MessageStore, MeshStateRecord } from "../message-store";
import { PREKEY_MESSAGE_TYPE, preKeyMessageIdentity } from "../messenger";
import { decodeEnvelopeBody, encodeEnvelopeBody } from "./envelope-body";
import { backgroundRelayWanted, meshTransports, normalizeMeshPreference, type MeshPreference } from "./mesh-preference";
import { packDevice } from "./offline-pack";
import type { UpMeshPlugin } from "./plugin";

export const PACK_REFRESH_MS = 6 * 3_600_000;
/** A packet held this long for someone not nearby is handed to the server by a phone with signal (design §8). */
export const BRIDGE_AFTER_MS = 30_000;
export const CREDENTIAL_REFRESH_BEFORE_MS = 3 * 86_400_000;

export interface MeshStatus {
  /** off: not started. unavailable: no credential or pack yet (go online once). on: running. */
  state: "off" | "unavailable" | "on";
  /** Phones with an open, verified link. */
  nearby: number;
}

export interface MeshRuntimeDeps {
  userId: string;
  deviceId: string;
  deviceNumber: number;
  store: MessageStore;
  api: {
    issueMeshCredential(deviceId: string, body: { linkKey: string; signKey?: string }): Promise<MeshCredential>;
    getOfflinePack(): Promise<OfflinePackResponse>;
    /** MS-10: hand over envelopes the mesh carried for others. */
    bridge?(body: MeshBridgeRequest): Promise<MeshBridgeResponse>;
  };
  plugin: UpMeshPlugin;
  crypto: MeshCrypto;
  now?: () => number;
  /** An envelope that arrived over the mesh, for the messenger (`messenger.receive(e, { road: "mesh" })`). */
  onEnvelope(envelope: ReceivedEnvelope): Promise<void>;
  /** The identity key a first (prekey) message names. Default: libsignal's PreKeySignalMessage. */
  preKeyIdentity?: (ciphertext: Uint8Array) => Uint8Array | null;
}

export class MeshRuntime {
  private node: MeshNode | null = null;
  private trust: MeshTrust | null = null;
  private listeners = new Set<(status: MeshStatus) => void>();
  private removers: Array<() => Promise<void>> = [];
  private current: MeshStatus = { state: "off", nearby: 0 };
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private radios: string[] = [];
  private readonly now: () => number;

  constructor(private readonly d: MeshRuntimeDeps) {
    this.now = d.now ?? Date.now;
  }

  get status(): MeshStatus {
    return this.current;
  }

  subscribe(listener: (status: MeshStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }

  /** The pack this phone holds, for answering in the server's place. */
  pack(): OfflinePackResponse | null {
    return this.d.store.meshState()?.pack ?? null;
  }

  get running(): boolean {
    return this.node !== null;
  }

  /** Devices with an open, verified link to this phone right now. */
  nearbyDevices(): string[] {
    return this.node?.openPeers().map((p) => p.claims.device) ?? [];
  }

  /** How the person set the mesh on this phone (MS-14); the defaults until they choose. */
  preference(): MeshPreference {
    return normalizeMeshPreference(this.d.store.meshState()?.preference);
  }

  /**
   * Keeps a changed preference (sealed, on this device) and applies what a
   * running mesh can take at once: relaying, the radios, the iPhone's
   * background relay. Whether the mesh runs at all is MeshControl's call.
   */
  async setPreference(patch: Partial<MeshPreference>): Promise<MeshPreference> {
    const before = this.preference();
    const next = normalizeMeshPreference({ ...before, ...patch });
    await this.ensureKey();
    await this.d.store.commit({ mesh: { ...this.d.store.meshState()!, preference: next } });
    const node = this.node;
    if (!node) return next;
    if (next.relay !== before.relay) node.setRelaying(next.relay);
    const radios = meshTransports(next);
    if (radios.length > 0 && radios.join() !== meshTransports(before).join()) {
      // The plugin starts again with the radios left on; the phones link again over those.
      node.closeLinks();
      this.set({ state: "on", nearby: 0 });
      this.radios = await this.d.plugin.start({ transports: radios }).then((r) => r.transports, () => []);
    }
    if (backgroundRelayWanted(next) !== backgroundRelayWanted(before)) {
      if (backgroundRelayWanted(next)) await this.configureRelay();
      else await this.d.plugin.clearRelay?.().catch(() => undefined);
    }
    return next;
  }

  /** The radios the plugin started with (`lan`, `ble`); empty while the mesh is not running. */
  activeTransports(): string[] {
    return this.node ? this.radios : [];
  }

  /** What this phone holds for other people: messages, and the bytes of all of it. */
  heldForOthers(): { messages: number; bytes: number } {
    const held = this.node?.heldForOthers;
    return { messages: held?.messages ?? 0, bytes: held?.bytes ?? 0 };
  }

  /** Until when this phone's credential is good and when its offline keys were last fetched (epoch ms), if it has them. */
  readiness(): { credentialExpiresAt: number | null; packFetchedAt: number | null } {
    const state = this.d.store.meshState();
    return { credentialExpiresAt: state?.credential?.expiresAt ?? null, packFetchedAt: state?.pack ? state.packFetchedAt : null };
  }

  /** The devices in reach and whose they are, as the offline pack names them (null: not in the pack this phone holds). */
  nearbyPeople(): Array<{ deviceId: string; userId: string | null }> {
    const pack = this.pack();
    return this.nearbyDevices().map((deviceId) => ({ deviceId, userId: (pack && packDevice(pack, deviceId)?.userId) ?? null }));
  }

  /**
   * While online: a link key if there is none, a fresh credential and pack
   * when due (`force`: now, whatever their age). Never throws; resolves false
   * if a fetch failed.
   */
  async refresh(options: { force?: boolean } = {}): Promise<boolean> {
    let state = await this.ensureKey();
    const now = this.now();
    let ok = true;
    try {
      const c = state.credential;
      if (options.force || !c || !c.signed || c.expiresAt - now < CREDENTIAL_REFRESH_BEFORE_MS) {
        const issued = await this.d.api.issueMeshCredential(this.d.deviceId, {
          linkKey: state.linkPublicKey,
          ...(state.signPublicKey ? { signKey: state.signPublicKey } : {}),
        });
        // Re-read: a preference may have been saved while the server answered.
        state = {
          ...(this.d.store.meshState() ?? state),
          credential: { payload: issued.payload, signature: issued.signature, expiresAt: issued.claims.exp * 1000, signed: Boolean(state.signPublicKey) },
        };
        await this.d.store.commit({ mesh: state });
      }
    } catch {
      // offline, or the mesh is off in this environment: keep what we have
      ok = false;
    }
    try {
      if (options.force || !state.pack || state.packFetchedAt === null || now - state.packFetchedAt > PACK_REFRESH_MS) {
        const pack = await this.d.api.getOfflinePack();
        state = { ...(this.d.store.meshState() ?? state), pack, packFetchedAt: now };
        await this.d.store.commit({ mesh: state });
        if (this.trust && state.pack) this.trust.acceptRevocations(state.pack.revocations);
      }
    } catch {
      // keep the pack we have
      ok = false;
    }
    // A fresh credential or pack: the native relay links with the same.
    if (this.node) await this.configureRelay();
    return ok;
  }

  /** iOS: what the background relay links with. */
  private async configureRelay(): Promise<void> {
    const state = this.d.store.meshState();
    if (!this.d.plugin.configureRelay || !state?.credential || !state.pack) return;
    // MS-14: the person turned relaying, or the background relay, off.
    if (!backgroundRelayWanted(this.preference())) return;
    await this.d.plugin
      .configureRelay({
        org: state.pack.org,
        device: this.d.deviceId,
        linkPrivateKey: state.linkPrivateKey,
        credential: { payload: state.credential.payload, signature: state.credential.signature },
        signingKeys: state.pack.signingKeys.map((k) => ({ keyId: k.keyId, publicKey: k.publicKey })),
        revocations: state.pack.revocations ? { payload: state.pack.revocations.payload, signature: state.pack.revocations.signature } : null,
      })
      .catch(() => undefined);
  }

  /** iOS: before the page is suspended, the relay takes what this phone holds for others. */
  async handoff(): Promise<void> {
    const node = this.node;
    if (!node || !this.d.plugin.handoff) return;
    const held = node.heldPackets().map((h) => ({ packet: bytesToBase64(encodePacket(h.packet)), storedAt: h.storedAt }));
    await this.d.plugin.handoff({ held, seen: [] }).catch(() => undefined);
  }

  /**
   * iOS: Up is back on screen. Takes what the relay held for others (held
   * here now, as seen) and delivers what arrived for this phone, once each.
   * Returns how many envelopes were delivered.
   */
  async collectFromRelay(): Promise<number> {
    const node = this.node;
    if (!node || !this.d.plugin.takeBack) return 0;
    let back: { held: Array<{ packet: string; storedAt: number }>; delivered: string[] };
    try {
      back = await this.d.plugin.takeBack();
    } catch {
      return 0;
    }
    for (const h of back.held) {
      try {
        node.adoptHeld(decodePacket(base64ToBytes(h.packet)), h.storedAt);
      } catch {
        // not a packet: skip it
      }
    }
    let delivered = 0;
    for (const d of back.delivered) {
      let packet;
      try {
        packet = decodePacket(base64ToBytes(d));
      } catch {
        continue;
      }
      if (packet.kind !== PacketKind.envelope || !node.acceptDelivered(packet)) continue;
      await this.receive(packet.id, packet.body);
      delivered++;
    }
    return delivered;
  }

  private async ensureKey(): Promise<MeshStateRecord> {
    const held = this.d.store.meshState();
    if (held?.signSeed) return held;
    const sign = this.d.crypto.generateSignKeyPair();
    const signKeys = { signSeed: bytesToBase64(sign.seed), signPublicKey: bytesToBase64(sign.publicKey) };
    let state: MeshStateRecord;
    if (held) {
      // From before MS-10: add a sign key; the next refresh re-issues the credential with it.
      state = { ...held, ...signKeys };
    } else {
      const pair = this.d.crypto.generateKeyPair();
      state = {
        linkPrivateKey: bytesToBase64(pair.privateKey),
        linkPublicKey: bytesToBase64(pair.publicKey),
        ...signKeys,
        credential: null,
        pack: null,
        packFetchedAt: null,
      };
    }
    await this.d.store.commit({ mesh: state });
    return state;
  }

  /** Joins the mesh if this phone has a credential and a pack, over the radios the person left on. */
  async start(): Promise<MeshStatus> {
    if (this.node) return this.current;
    const preference = this.preference();
    const transports = meshTransports(preference);
    if (transports.length === 0) {
      this.set({ state: "off", nearby: 0 });
      return this.current;
    }
    const state = this.d.store.meshState();
    if (!state?.credential || !state.pack || state.credential.expiresAt <= this.now()) {
      this.set({ state: "unavailable", nearby: 0 });
      return this.current;
    }
    const trust = new MeshTrust(state.pack.org, state.pack.signingKeys, this.d.crypto);
    trust.acceptRevocations(state.pack.revocations);
    const plugin = this.d.plugin;
    const node = new MeshNode({
      device: this.d.deviceId,
      identity: { linkPrivateKey: base64ToBytes(state.linkPrivateKey), credential: state.credential },
      trust,
      crypto: this.d.crypto,
      now: this.now,
      relay: preference.relay,
      transport: {
        send: (peer, chunk) => void plugin.send({ peer, data: bytesToBase64(chunk) }).catch(() => undefined),
        // A link the page closed (a refused credential, a broken frame): drop it so the phones link again.
        disconnect: (peer) => void plugin.disconnect({ peer }).catch(() => undefined),
      },
      onPacket: (packet) => {
        if (packet.kind === PacketKind.envelope) void this.receive(packet.id, packet.body);
      },
      onPeerOpen: () => this.set({ state: "on", nearby: node.openPeers().length }),
      onPeerClosed: () => this.set({ state: "on", nearby: node.openPeers().length }),
    });
    await node.ready();
    this.trust = trust;
    this.node = node;
    this.removers = await Promise.all([
      plugin.addListener("peerUp", (e) => node.peerUp(e.peer, { initiator: e.initiator, mtu: e.mtu })),
      plugin.addListener("peerDown", (e) => node.peerDown(e.peer)),
      plugin.addListener("frame", (e) => node.frame(e.peer, base64ToBytes(e.data))),
    ]).then((handles) => handles.map((h) => () => h.remove()));
    this.radios = (await plugin.start({ transports })).transports;
    this.tickTimer = setInterval(() => node.tick(), 5_000);
    this.set({ state: "on", nearby: 0 });
    if (plugin.configureRelay) {
      // iOS (MS-13): the native relay stands in while the page is suspended.
      await this.configureRelay();
      const ended = await plugin.addListener("relayEnded", () => void this.collectFromRelay());
      this.removers.push(() => ended.remove());
      if (typeof document !== "undefined") {
        const onVisibility = () => {
          if (document.visibilityState === "hidden") void this.handoff();
        };
        document.addEventListener("visibilitychange", onVisibility);
        this.removers.push(async () => document.removeEventListener("visibilitychange", onVisibility));
      }
      // Anything the relay kept from before this page loaded.
      await this.collectFromRelay();
    }
    return this.current;
  }

  /** `forget`: the panic wipe; the native relay forgets its key and what it held too. */
  async stop(options: { forget?: boolean } = {}): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    for (const remove of this.removers) await remove().catch(() => undefined);
    this.removers = [];
    this.node = null;
    this.trust = null;
    this.radios = [];
    await this.d.plugin.stop().catch(() => undefined);
    if (options.forget) await this.d.plugin.clearRelay?.().catch(() => undefined);
    this.set({ state: "off", nearby: 0 });
  }

  /**
   * Offers each envelope of a send to the phones around. Returns the ones a
   * link took. Each is also held here (and by every phone that relays it) for
   * up to 12 hours, for a device that is not in range yet (MS-8).
   */
  async send(conversationId: string, request: SendMessageRequest, sentAt: string): Promise<SentEnvelope[]> {
    const node = this.node;
    const pack = this.pack();
    if (!node || !pack) return [];
    const day = utcDay(this.now());
    const seed = this.d.store.meshState()?.signSeed;
    const taken: SentEnvelope[] = [];
    for (const envelope of request.envelopes) {
      const to = await recipientHint(pack.org, envelope.deviceId, day);
      const ciphertext = base64ToBytes(envelope.ciphertext);
      // Signed, so a phone with signal can hand it to the server on our behalf (MS-10).
      const signature = seed
        ? toBase64Url(
            this.d.crypto.ed25519Sign(
              base64ToBytes(seed),
              new TextEncoder().encode(
                meshEnvelopeSigningText({
                  org: pack.org,
                  conversationId,
                  senderDeviceId: this.d.deviceId,
                  hintHex: hex(to),
                  type: envelope.type,
                  sentAt,
                  ciphertextSha256Hex: hex(new Uint8Array(await crypto.subtle.digest("SHA-256", ciphertext as BufferSource))),
                }),
              ),
            ),
          )
        : undefined;
      const body = encodeEnvelopeBody({
        conversationId,
        senderUserId: this.d.userId,
        senderDeviceId: this.d.deviceId,
        senderDeviceNumber: this.d.deviceNumber,
        type: envelope.type,
        ciphertext,
        sentAt,
        ...(signature ? { signature } : {}),
      });
      const { packet, links } = node.send({ kind: PacketKind.envelope, to, body });
      if (links > 0) taken.push({ deviceId: envelope.deviceId, id: `env_${hex(packet.id)}` });
    }
    return taken;
  }

  /**
   * The bridge (design §8): while this phone has signal, hand the server the
   * envelopes it has held for 30 s or more for phones that are not nearby.
   * Each one the server takes (or refuses for good) is dropped here, and an
   * ack tells the rest of the mesh. Returns how many were delivered.
   * `minAgeMs: 0`: the mesh is about to stop here, so nothing waits its turn.
   */
  async bridge(options: { minAgeMs?: number } = {}): Promise<number> {
    const node = this.node;
    const pack = this.pack();
    const send = this.d.api.bridge;
    if (!node || !pack || !send) return 0;
    const day = utcDay(this.now());
    const nearby = new Set<string>();
    for (const device of this.nearbyDevices()) {
      for (const d of [day - 1, day, day + 1]) nearby.add(hex(await recipientHint(pack.org, device, d)));
    }
    const candidates: Array<{ id: Uint8Array; packet: MeshBridgePacket }> = [];
    for (const held of node.heldEnvelopes(options.minAgeMs ?? BRIDGE_AFTER_MS)) {
      if (nearby.has(hex(held.to))) continue; // its phone is in range: the mesh will get it there
      const e = decodeEnvelopeBody(held.body);
      if (!e?.signature || e.senderDeviceId === this.d.deviceId) continue; // our own go by the outbox
      candidates.push({
        id: held.id,
        packet: {
          hint: bytesToBase64(held.to),
          created: held.created,
          conversationId: e.conversationId,
          senderUserId: e.senderUserId,
          senderDeviceId: e.senderDeviceId,
          senderDeviceNumber: e.senderDeviceNumber,
          type: e.type,
          ciphertext: bytesToBase64(e.ciphertext),
          sentAt: e.sentAt,
          signature: e.signature,
        },
      });
    }
    let delivered = 0;
    for (let i = 0; i < candidates.length; i += MESH_BRIDGE_LIMITS.maxPackets) {
      const batch = candidates.slice(i, i + MESH_BRIDGE_LIMITS.maxPackets);
      let response: MeshBridgeResponse;
      try {
        response = await send({ packets: batch.map((c) => c.packet) });
      } catch {
        return delivered; // offline again: next time
      }
      response.results.forEach((outcome, j) => {
        if (outcome === "retry") return;
        if (outcome === "delivered") delivered++;
        node.acknowledge(batch[j]!.id);
      });
    }
    return delivered;
  }

  private async receive(packetId: Uint8Array, body: Uint8Array): Promise<void> {
    const envelope = decodeEnvelopeBody(body);
    const pack = this.pack();
    if (!envelope || !pack) return;
    // The sender must be a device the pack knows, under the member it claims.
    const device = packDevice(pack, envelope.senderDeviceId);
    if (!device || device.userId !== envelope.senderUserId || device.deviceNumber !== envelope.senderDeviceNumber) return;
    if (this.trust?.isRevoked(envelope.senderDeviceId)) return;
    // A first message names its sender's identity key: it must be the one the server vouched for.
    if (envelope.type === PREKEY_MESSAGE_TYPE) {
      const identity = (this.d.preKeyIdentity ?? preKeyMessageIdentity)(envelope.ciphertext);
      if (!identity || bytesToBase64(identity) !== device.identityKey) return;
    }
    await this.d
      .onEnvelope({
        id: `env_${hex(packetId)}`,
        conversationId: envelope.conversationId,
        senderUserId: envelope.senderUserId,
        senderDeviceId: envelope.senderDeviceId,
        senderDeviceNumber: envelope.senderDeviceNumber,
        type: envelope.type,
        ciphertext: bytesToBase64(envelope.ciphertext),
        receivedAt: new Date(this.now()).toISOString(),
      })
      .catch(() => undefined);
  }

  private set(next: MeshStatus): void {
    this.current = next;
    for (const l of this.listeners) l(next);
  }
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
