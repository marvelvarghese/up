"use client";

import * as React from "react";
import { socketPath, socketProtocols } from "@saas/sdk";
import { useSession } from "@/lib/session";
import { openIndexedDbBackend, messageDatabaseName } from "@/lib/up/message-backend";
import { MessageStore, messageSortKey, type ContactRecord, type ConversationRecord, type StoredMessage } from "@/lib/up/message-store";
import { Messenger } from "@/lib/up/messenger";
import { MailboxSocket, type ConnectionState } from "@/lib/up/mailbox-socket";
import { personName } from "@/lib/up/people";
import { useDevice } from "./device-provider";
import { usePeople, useWorkspace } from "./workspace-context";

interface MessengerCtx {
  messenger: Messenger | null;
  connection: ConnectionState;
  /** The message store would not open (storage refused, a broken database). */
  failed: string | null;
  reconnect(): void;
}

const Ctx = React.createContext<MessengerCtx>({ messenger: null, connection: "stopped", failed: null, reconnect: () => {} });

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
  const namesRef = React.useRef<(userId: string) => string>(() => "Someone");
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
  const socketRef = React.useRef<MailboxSocket | null>(null);

  React.useEffect(() => {
    if (!deviceId || !deviceNumber || !crypto || !session) return;
    let cancelled = false;
    let built: { messenger: Messenger; socket: MailboxSocket; store: MessageStore } | null = null;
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
        api: {
          createConversation: (body) => messaging().createConversation(orgId, body),
          getConversation: (id) => messaging().getConversation(orgId, id),
          listConversations: (cursor) => messaging().listConversations(orgId, cursor ? { cursor } : {}),
          updateConversationMembers: (id, body) => messaging().updateConversationMembers(orgId, id, body),
          fetchPreKeyBundles: (userId, exclude) =>
            messaging().fetchPreKeyBundles(orgId, userId, exclude ? { excludeDevice: exclude } : {}),
          sendMessage: (conversationId, body, idempotencyKey) =>
            messaging().sendMessage(orgId, conversationId, body, { idempotencyKey }),
          uploadAttachment: (ciphertext) => messaging().uploadAttachment(orgId, ciphertext),
          deleteAttachment: async (attachmentId) => {
            await messaging().deleteAttachment(orgId, attachmentId);
          },
        },
      });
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
          if (next === "revoked") session.markRevoked();
        },
        onConnected: () => {
          created.pump();
          void created.syncConversations().catch(() => undefined);
        },
      });
      built = { messenger: created, socket, store };
      setMessenger(created);
      socketRef.current = socket;
      socket.start();
      created.pump();
      void created.syncConversations().catch(() => undefined);
    })().catch((error: unknown) => {
      if (!cancelled) setFailed(error instanceof Error ? error.message : String(error));
    });

    const online = () => socketRef.current?.reconnectNow();
    window.addEventListener("online", online);
    const pruneTimer = window.setInterval(() => {
      void built?.messenger.pruneExpired();
    }, 5_000);
    return () => {
      cancelled = true;
      window.removeEventListener("online", online);
      window.clearInterval(pruneTimer);
      socketRef.current = null;
      setMessenger(null);
      setConnection("stopped");
      if (built) {
        built.socket.stop();
        built.messenger.stop();
        built.store.close();
      }
    };
  }, [deviceId, deviceNumber, crypto, session, org.id, user.id]);

  const reconnect = React.useCallback(() => socketRef.current?.reconnectNow(), []);
  const value = React.useMemo(() => ({ messenger, connection, failed, reconnect }), [messenger, connection, failed, reconnect]);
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
