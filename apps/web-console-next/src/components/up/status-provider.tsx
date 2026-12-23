"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import type { StatusItemSummary } from "@saas/contracts/messaging";
import { useSession } from "@/lib/session";
import { fromBase64, toBase64 } from "@/lib/up/base64";
import type { StatusRecord } from "@/lib/up/message-store";
import {
  buildStatusBoard,
  decryptStatus,
  encryptStatus,
  expiredRecords,
  statusKeyFromBase64,
  type StatusBoard,
  type StatusContent,
} from "@/lib/up/status";
import {
  DEFAULT_STATUS_AUDIENCE,
  readStatusAudience,
  statusAudience,
  statusSkipped,
  type StatusAudienceSetting,
} from "@/lib/up/groups/status-audience";
import { setStatusAudienceEverywhere } from "@/lib/up/groups/own-sync";
import { useDevice } from "./device-provider";
import { useMessenger } from "./messenger-provider";
import { usePeople, useWorkspace } from "./workspace-context";

/** An opened item: its content, and for an image, an object URL to show it from. */
export interface OpenedStatus {
  content: StatusContent;
  imageUrl: string | null;
}

interface StatusCtx {
  board: StatusBoard | null;
  /** Items from others not seen yet: the dot on the Status tab. */
  unseen: number;
  error: string | null;
  refresh(): Promise<void>;
  post(content: StatusContent): Promise<void>;
  remove(statusId: string): Promise<void>;
  open(statusId: string): Promise<OpenedStatus>;
  markSeen(statusId: string): void;
  record(statusId: string): StatusRecord | null;
  /** Who sees what this member posts from now on (up-groups GR-5). */
  audience: StatusAudienceSetting;
  setAudience(setting: StatusAudienceSetting): Promise<void>;
}

const Ctx = React.createContext<StatusCtx | null>(null);

const POLL_MS = 60_000;

/**
 * Status for this device (UP7): the server's list of live items merged with
 * the keys this device holds, posting (encrypt, post the ciphertext, send the
 * key to every member device), opening, seen state and expiry. Mounted inside
 * the messenger, whose store keeps the keys.
 */
export function StatusProvider({ children }: { children: React.ReactNode }) {
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { messenger } = useMessenger();
  const { state } = useDevice();
  const people = usePeople(org.id);
  const deviceId = state.status === "ready" ? state.device.deviceId : null;
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const peopleRef = React.useRef<string[]>([]);
  peopleRef.current = (people.data?.people ?? []).map((person) => person.userId);

  const [items, setItems] = React.useState<StatusItemSummary[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);
  const [now, setNow] = React.useState(() => Date.now());
  const opened = React.useRef(new Map<string, Promise<OpenedStatus>>());

  const refresh = React.useCallback(async () => {
    try {
      const response = await clientRef.current.messaging.listStatus(org.id);
      setItems(response.items);
      setError(null);
      setNow(Date.now());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [org.id]);

  // The list: now, every minute, and when a key arrives (a new item, most likely).
  React.useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  React.useEffect(() => {
    if (!messenger) return;
    let keys = messenger.store.statuses().length;
    return messenger.subscribe((event) => {
      if (event.type !== "status") return;
      setVersion((v) => v + 1);
      const count = messenger.store.statuses().length;
      if (count > keys) void refresh();
      keys = count;
    });
  }, [messenger, refresh]);

  // Expired keys are deleted; the board drops expired items by their own time.
  React.useEffect(() => {
    if (!messenger) return;
    const sweep = () => {
      setNow(Date.now());
      void messenger.forgetStatuses(expiredRecords(messenger.store.statuses(), Date.now()));
    };
    sweep();
    const timer = setInterval(sweep, 30_000);
    return () => clearInterval(timer);
  }, [messenger]);

  // Release image URLs when the workspace closes.
  React.useEffect(() => {
    const cache = opened.current;
    return () => {
      for (const promise of cache.values()) void promise.then((o) => o.imageUrl && URL.revokeObjectURL(o.imageUrl)).catch(() => undefined);
      cache.clear();
    };
  }, []);

  const board = React.useMemo(
    // up-safety SF-1: a blocked person's Status is not shown (their keys are not kept either).
    () =>
      items && messenger
        ? buildStatusBoard(items.filter((item) => !messenger.isPersonBlocked(item.authorUserId)), messenger.store.statuses(), { selfId: user.id, now })
        : null,
    // `version` re-reads the store's keys.
    [items, messenger, user.id, now, version],
  );
  const unseen = board ? board.recent.reduce((sum, author) => sum + author.unseen, 0) : 0;

  const post = React.useCallback(
    async (content: StatusContent) => {
      if (!messenger || !deviceId) throw new Error(t("statusProvider.thisDeviceIsNotReadyYet"));
      const { ciphertext, key } = await encryptStatus(content);
      const { status } = await clientRef.current.messaging.postStatus(org.id, { authorDeviceId: deviceId, ciphertext: toBase64(ciphertext) });
      const record: StatusRecord = {
        id: status.id,
        authorUserId: user.id,
        key: toBase64(key),
        expiresAt: status.expiresAt,
        receivedAt: status.createdAt,
        seen: true,
        viewSent: true,
        viewers: [],
      };
      // What was just posted opens without fetching it back.
      opened.current.set(status.id, Promise.resolve(toOpened(content)));
      // up-groups GR-5: the key goes to the audience; everyone else gets a skip. The people this member blocked (SF-1) are never in it.
      const members = peopleRef.current;
      const blocked = messenger.blockedPeople();
      const audience = statusAudience({ members, selfId: user.id, setting: readStatusAudience(messenger.store), blocked });
      await messenger.shareStatus(record, audience, statusSkipped(members, user.id, audience, blocked));
      await refresh();
    },
    [messenger, deviceId, org.id, user.id, refresh],
  );

  const remove = React.useCallback(
    async (statusId: string) => {
      await clientRef.current.messaging.deleteStatus(org.id, statusId);
      await messenger?.forgetStatuses([statusId]);
      setItems((current) => current?.filter((item) => item.id !== statusId) ?? null);
    },
    [org.id, messenger],
  );

  const open = React.useCallback(
    (statusId: string): Promise<OpenedStatus> => {
      const known = opened.current.get(statusId);
      if (known) return known;
      const record = messenger?.store.status(statusId);
      if (!record) return Promise.reject(new Error("waiting for the key"));
      const loading = (async () => {
        const { item } = await clientRef.current.messaging.getStatus(org.id, statusId);
        const content = await decryptStatus(fromBase64(item.ciphertext), statusKeyFromBase64(record.key));
        return toOpened(content);
      })();
      opened.current.set(statusId, loading);
      loading.catch(() => opened.current.delete(statusId));
      return loading;
    },
    [messenger, org.id],
  );

  const audience = React.useMemo(
    () => (messenger ? readStatusAudience(messenger.store) : DEFAULT_STATUS_AUDIENCE),
    // `version` re-reads the store after a save.
    [messenger, version],
  );
  const setAudience = React.useCallback(
    async (setting: StatusAudienceSetting) => {
      if (!messenger) throw new Error(t("statusProvider.thisDeviceIsNotReadyYet"));
      // Here, and on this member's other devices (up-groups GR-6).
      await setStatusAudienceEverywhere(messenger.groups, setting);
      setVersion((v) => v + 1);
    },
    [messenger],
  );

  const markSeen = React.useCallback((statusId: string) => void messenger?.markStatusSeen(statusId), [messenger]);
  const record = React.useCallback((statusId: string) => messenger?.store.status(statusId) ?? null, [messenger]);

  const value = React.useMemo<StatusCtx>(
    () => ({ board, unseen, error, refresh, post, remove, open, markSeen, record, audience, setAudience }),
    // `version`: viewers and seen state live in the store.
    [board, unseen, error, refresh, post, remove, open, markSeen, record, audience, setAudience, version],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function toOpened(content: StatusContent): OpenedStatus {
  if (content.type !== "image") return { content, imageUrl: null };
  const blob = new Blob([fromBase64(content.data) as BlobPart], { type: content.mime });
  return { content, imageUrl: URL.createObjectURL(blob) };
}

export function useStatus(): StatusCtx {
  const value = React.useContext(Ctx);
  if (!value) throw new Error("useStatus must be used inside the StatusProvider");
  return value;
}

/** The tab's dot, safe to call outside the provider (0 there). */
export function useUnseenStatus(): number {
  return React.useContext(Ctx)?.unseen ?? 0;
}
