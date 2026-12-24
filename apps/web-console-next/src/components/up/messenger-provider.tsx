"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { socketPath, socketProtocols } from "@saas/sdk";
import { useSession } from "@/lib/session";
import { openIndexedDbBackend, messageDatabaseName } from "@/lib/up/message-backend";
import { MessageStore, messageSortKey, type ContactRecord, type ConversationRecord, type StoredMessage } from "@/lib/up/message-store";
import { Messenger } from "@/lib/up/messenger";
import { MailboxSocket, type ConnectionState } from "@/lib/up/mailbox-socket";
import { personName } from "@/lib/up/people";
import { upPlatform } from "@/lib/up/platform";
import { onPanicWipe } from "@/lib/up/panic-wipe";
import { meshAwareApi } from "@/lib/up/mesh/mesh-api";
import type { MeshControl } from "@/lib/up/mesh/mesh-control";
import { indexedDbKeptMedia } from "@/lib/up/media/kept-media";
import { watchKeptMedia } from "@/lib/up/media/kept-sweep";
import { indexedDbPendingUploads, pendingUploadsDatabaseName } from "@/lib/up/media/pending-uploads";
import type { MeshRuntime, MeshStatus } from "@/lib/up/mesh/mesh-runtime";
import { useDevice } from "./device-provider";
import { usePeople, useWorkspace } from "./workspace-context";

interface MessengerCtx {
  messenger: Messenger | null;
  connection: ConnectionState;
  /** The message store would not open (storage refused, a broken database). */
  failed: string | null;
  /** New messages cannot be kept right now (the key store or the database is unavailable): they stay with the server (HD-10). */
  notSaved: string | null;
  reconnect(): void;
  /** The offline mesh, in the native app only (up-mesh MS-6); null on the web. */
  mesh: MeshStatus | null;
  /** What Settings → Mesh reads and changes (MS-14); null on the web and until the mesh is set up. */
  meshControl: MeshControl | null;
}

const Ctx = React.createContext<MessengerCtx>({ messenger: null, connection: "stopped", failed: null, notSaved: null, reconnect: () => {}, mesh: null, meshControl: null });

export function readReceiptsPrefKey(userId: string): string {
  return `up:prefs:read-receipts:${userId}`;
}

export function readReadReceiptsPref(userId: string): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(readReceiptsPrefKey(userId)) !== "off";
  } catch {
    return true;
  }
}

export function writeReadReceiptsPref(userId: string, enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(readReceiptsPrefKey(userId), enabled ? "on" : "off");
  } catch {
    // ignore storage errors
  }
}

/**
 * Messaging for this device (UP3): the encrypted message store, the
 * messenger that sends and receives, and the live socket to the device's
 * Mailbox. Mounted inside the device gate, so it exists only while this tab
 * holds the crypto store, and closes everything when it unmounts.
 */
export function MessengerProvider({ children }: { children: React.ReactNode }) {
  const { org, user } = useWorkspace();
  const { state, session } = useDevice();
  const { client } = useSession();
  const people = usePeople(org.id);
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const namesRef = React.useRef<(userId: string) => string>(() => t("common.someone"));
  namesRef.current = (userId: string) => {
    const person = people.data?.people.find((candidate) => candidate.userId === userId);
    return person ? personName(person) : personName({ userId, displayName: null, email: null });
  };

  const device = state.status === "ready" ? state.device : null;
  const deviceId = device?.deviceId ?? null;
  const deviceNumber = device?.deviceNumber ?? null;
  const crypto = session?.store ?? null;

  const [messenger, setMessenger] = React.useState<Messenger | null>(null);
  const [connection, setConnection] = React.useState<ConnectionState>("stopped");
  const [failed, setFailed] = React.useState<string | null>(null);
  const [notSaved, setNotSaved] = React.useState<string | null>(null);
  const socketRef = React.useRef<MailboxSocket | null>(null);
  const meshRef = React.useRef<MeshRuntime | null>(null);
  const [mesh, setMesh] = React.useState<MeshStatus | null>(null);
  const controlRef = React.useRef<MeshControl | null>(null);
  const [meshControl, setMeshControl] = React.useState<MeshControl | null>(null);

  React.useEffect(() => {
    if (!deviceId || !deviceNumber || !crypto || !session) return;
    let cancelled = false;
    let built: { messenger: Messenger; socket: MailboxSocket; store: MessageStore; mesh?: MeshRuntime } | null = null;
    let stopNativePush: (() => void) | null = null;
    const messaging = () => clientRef.current.messaging;
    const orgId = org.id;

    (async () => {
      const name = messageDatabaseName(orgId, user.id);
      const store = await MessageStore.open(await openIndexedDbBackend(name), name);
      if (cancelled) return store.close();
      const created = new Messenger({
        userId: user.id,
        deviceId,
        deviceNumber,
        crypto,
        store,
        now: () => Date.now(),
        nameOf: (userId) => namesRef.current(userId),
        onPreKeyMessage: () => void session.maintainPreKeys(),
        readReceiptsEnabled: readReadReceiptsPref(user.id),
        onStorage: (failure) => {
          if (!cancelled) setNotSaved(failure);
        },
        uploads: indexedDbPendingUploads(pendingUploadsDatabaseName(orgId, user.id)),
        // In the native app, the offline mesh answers when the server cannot be reached (up-mesh MS-6).
        api: meshAwareApi({
          createConversation: (body) => messaging().createConversation(orgId, body),
          getConversation: (id) => messaging().getConversation(orgId, id),
          listConversations: (cursor) => messaging().listConversations(orgId, cursor ? { cursor } : {}),
          updateConversationMembers: (id, body) => messaging().updateConversationMembers(orgId, id, body),
          updateConversationRoles: (id, body) => messaging().updateConversationRoles(orgId, id, body),
          groupInvites: {
            get: async (id) => (await messaging().getConversationInvite(orgId, id)).invite,
            reset: async (id) => (await messaging().resetConversationInvite(orgId, id)).invite,
            remove: async (id) => {
              await messaging().deleteConversationInvite(orgId, id);
            },
            join: (id, token) => messaging().joinConversation(orgId, id, { token }),
          },
          fetchPreKeyBundles: (userId, exclude) =>
            messaging().fetchPreKeyBundles(orgId, userId, exclude ? { excludeDevice: exclude } : {}),
          sendMessage: (conversationId, body, idempotencyKey) =>
            messaging().sendMessage(orgId, conversationId, body, { idempotencyKey }),
          uploadAttachment: (ciphertext) => messaging().uploadAttachment(orgId, ciphertext),
          deleteAttachment: async (attachmentId) => {
            await messaging().deleteAttachment(orgId, attachmentId);
          },
          // up-flow FL-2: the server leaves out the push for a muted chat.
          setConversationMute: async (conversationId, until) => {
            await messaging().putConversationMute(orgId, conversationId, { until });
          },
          listConversationMutes: async () => (await messaging().listConversationMutes(orgId)).mutes,
        }, { mesh: () => meshRef.current, store: () => store, userId: user.id, deviceId }),
      });
      // Kept media follows its message: expired, deleted, deleted for everyone (up-media MD-6).
      watchKeptMedia(created, indexedDbKeptMedia(pendingUploadsDatabaseName(orgId, user.id)));
      const socket = new MailboxSocket({
        createTicket: () => messaging().createSocketTicket(orgId, deviceId),
        protocols: socketProtocols,
        openSocket: (protocols) => {
          const base = clientRef.current.transport.baseUrl.replace(/^http/, "ws");
          return new WebSocket(`${base}${socketPath(orgId, deviceId)}`, protocols);
        },
        onEnvelope: (envelope) => created.receive(envelope),
        onEphemeral: (envelope) => {
          void created.receiveEphemeral(envelope);
        },
        onState: (next) => {
          setConnection(next);
          controlRef.current?.setConnection(next);
          if (next === "revoked") session.markRevoked();
        },
        onConnected: () => {
          created.pump();
          void created.syncConversations().catch(() => undefined);
          // The mesh fetches what is due, then runs or stops as the person set it (MS-14), then bridges.
          void controlRef.current?.connected();
        },
      });
      built = { messenger: created, socket, store };
      setMessenger(created);
      socketRef.current = socket;
      socket.start();
      created.pump();
      void created.syncConversations().catch(() => undefined);

      // The offline mesh: the native app only.
      if (upPlatform() !== "web") {
        const { nativeMeshPlugin } = await import("@/lib/up/mesh/plugin");
        const plugin = await nativeMeshPlugin();
        if (plugin && !cancelled) {
          const [{ MeshRuntime }, { loadMeshCrypto }, { MeshControl }] = await Promise.all([
            import("@/lib/up/mesh/mesh-runtime"),
            import("@/lib/up/mesh/mesh-crypto"),
            import("@/lib/up/mesh/mesh-control"),
          ]);
          const runtime = new MeshRuntime({
            userId: user.id,
            deviceId,
            deviceNumber,
            store,
            plugin,
            crypto: await loadMeshCrypto(),
            api: {
              issueMeshCredential: (id, body) => messaging().issueMeshCredential(orgId, id, body),
              getOfflinePack: () => messaging().getOfflinePack(orgId),
              bridge: (body) => messaging().bridgeMeshPackets(orgId, body),
            },
            onEnvelope: (envelope) => created.receive(envelope, { road: "mesh" }),
          });
          if (cancelled) return;
          meshRef.current = runtime;
          built.mesh = runtime;
          runtime.subscribe((status) => {
            setMesh(status);
            // Someone came into range: what waits in the outbox may reach them now.
            if (status.nearby > 0) created.pump();
          });
          await runtime.refresh();
          if (cancelled) return;
          // MS-14: whether it runs now is the person's choice (off, only with no connection, always).
          const control = new MeshControl({
            runtime,
            plugin,
            platform: upPlatform() === "ios" ? "ios" : "android",
            deviceOffline: () => navigator.onLine === false,
          });
          controlRef.current = control;
          setMeshControl(control);
          control.setConnection(socket.state);
        }
        // Native push (MS-12): the server can wake this phone with a content-free "New message".
        const { startNativePush } = await import("@/lib/up/native-push");
        if (!cancelled) {
          stopNativePush = await startNativePush({
            register: (body) => messaging().putNativePush(orgId, deviceId, body),
            // up-calls CL-4: an iPhone's second token, the one a call push goes to.
            ...(await (await import("@/lib/up/calls/voip-token")).nativeVoipSource()),
          });
        }
      }
    })().catch((error: unknown) => {
      if (!cancelled) setFailed(error instanceof Error ? error.message : String(error));
    });

    // A panic wipe closes everything that holds the message database open first.
    const offPanic = onPanicWipe(async () => {
      cancelled = true;
      controlRef.current?.dispose();
      await built?.mesh?.stop({ forget: true });
      // The iPhone's relay may hold a key from an earlier page, even if the mesh never started this time (MS-13).
      if (upPlatform() !== "web") await (await import("@/lib/up/mesh/plugin")).clearNativeRelay();
      built?.socket.stop();
      built?.messenger.stop();
      built?.store.close();
    });
    const online = () => socketRef.current?.reconnectNow();
    window.addEventListener("online", online);
    const pruneTimer = window.setInterval(() => {
      void built?.messenger.pruneExpired();
    }, 5_000);
    // The offline pack and the mesh credential are refreshed while online.
    const meshTimer = window.setInterval(() => {
      void meshRef.current?.refresh();
    }, 30 * 60_000);
    // While online, this phone is a bridge for the mesh around it (MS-10).
    const bridgeTimer = window.setInterval(() => {
      if (socketRef.current?.state === "open") void meshRef.current?.bridge();
    }, 30_000);
    return () => {
      cancelled = true;
      offPanic();
      window.removeEventListener("online", online);
      window.clearInterval(pruneTimer);
      window.clearInterval(meshTimer);
      window.clearInterval(bridgeTimer);
      socketRef.current = null;
      setMessenger(null);
      setConnection("stopped");
      setNotSaved(null);
      meshRef.current = null;
      setMesh(null);
      controlRef.current?.dispose();
      controlRef.current = null;
      setMeshControl(null);
      stopNativePush?.();
      if (built) {
        void built.mesh?.stop();
        built.socket.stop();
        built.messenger.stop();
        built.store.close();
      }
    };
  }, [deviceId, deviceNumber, crypto, session, org.id, user.id]);

  const reconnect = React.useCallback(() => socketRef.current?.reconnectNow(), []);
  const value = React.useMemo(
    () => ({ messenger, connection, failed, notSaved, reconnect, mesh, meshControl }),
    [messenger, connection, failed, notSaved, reconnect, mesh, meshControl],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMessenger(): MessengerCtx {
  return React.useContext(Ctx);
}

/** The conversations this browser knows, re-read whenever one changes. */
export function useConversations(): ConversationRecord[] | null {
  const { messenger } = useMessenger();
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    if (!messenger) return;
    return messenger.subscribe((event) => {
      if (event.type === "conversations") setVersion((v) => v + 1);
    });
  }, [messenger]);
  return React.useMemo(() => (messenger ? messenger.store.conversations() : null), [messenger, version]);
}

export function useContact(userId: string | null): ContactRecord | null {
  const { messenger } = useMessenger();
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    if (!messenger) return;
    return messenger.subscribe((event) => {
      if (event.type === "contacts") setVersion((v) => v + 1);
    });
  }, [messenger]);
  return React.useMemo(() => (messenger && userId ? messenger.store.contact(userId) : null), [messenger, userId, version]);
}

/** User ids currently typing in a conversation (UP6). */
export function useTyping(conversationId: string | null): string[] {
  const { messenger } = useMessenger();
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    if (!messenger || !conversationId) return;
    return messenger.subscribe((event) => {
      if (event.type === "typing" && event.conversationId === conversationId) setVersion((v) => v + 1);
    });
  }, [messenger, conversationId]);
  return React.useMemo(
    () => (messenger && conversationId ? messenger.typingUsers(conversationId) : []),
    [messenger, conversationId, version],
  );
}

const PAGE = 60;

export interface ThreadState {
  messages: StoredMessage[];
  loading: boolean;
  hasMore: boolean;
  loadOlder(): Promise<void>;
}

function upsert(list: StoredMessage[], incoming: StoredMessage[]): StoredMessage[] {
  const byId = new Map(list.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => (messageSortKey(a) < messageSortKey(b) ? -1 : 1));
}

/**
 * One conversation's messages, newest page first loaded, older pages on
 * demand, kept current from the messenger's events. A long history is read
 * sixty messages at a time, so a thread never renders thousands of bubbles.
 */
export function useThread(conversationId: string | null): ThreadState {
  const { messenger } = useMessenger();
  const [messages, setMessages] = React.useState<StoredMessage[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [hasMore, setHasMore] = React.useState(false);
  const loadingOlder = React.useRef(false);

  React.useEffect(() => {
    setMessages([]);
    setHasMore(false);
    if (!messenger || !conversationId) {
      setLoading(!messenger);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const pending: StoredMessage[] = [];
    let loaded = false;
    const unsubscribe = messenger.subscribe((event) => {
      if (event.type === "messages" && event.conversationId === conversationId) {
        if (!loaded) pending.push(...event.messages);
        else setMessages((current) => upsert(current, event.messages));
      } else if (event.type === "removed" && event.conversationId === conversationId) {
        const ids = new Set(event.ids);
        setMessages((current) => current.filter((message) => !ids.has(message.id)));
      }
    });
    void messenger.store.page(conversationId, null, PAGE).then((page) => {
      if (cancelled) return;
      loaded = true;
      setMessages(upsert(page, pending));
      setHasMore(page.length === PAGE);
      setLoading(false);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [messenger, conversationId]);

  const loadOlder = React.useCallback(async () => {
    if (!messenger || !conversationId || loadingOlder.current || !hasMore) return;
    const first = messages[0];
    if (!first) return;
    loadingOlder.current = true;
    try {
      const page = await messenger.store.page(conversationId, messageSortKey(first), PAGE);
      setMessages((current) => upsert(current, page));
      setHasMore(page.length === PAGE);
    } finally {
      loadingOlder.current = false;
    }
  }, [messenger, conversationId, hasMore, messages]);

  return { messages, loading, hasMore, loadOlder };
}
