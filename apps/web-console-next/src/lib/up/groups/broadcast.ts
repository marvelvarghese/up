/**
 * Broadcast lists (GR-6, design §8): a saved set of people, and one message
 * sent to each of them as a separate direct message.
 *
 * A list lives in the device's sealed store and travels to the member's
 * other devices as `own-sync` notes (./own-sync.ts). The server is never
 * told a list exists. A message to a list is an ordinary `text` in each
 * person's direct chat, with its own id and nothing that marks it as part
 * of a broadcast: a recipient cannot see the list or who else is on it.
 */
import { t } from "../../i18n";
import type { ConversationRecord, MessageStore, StoreChanges, StoredMessage } from "../message-store";

export const MAX_BROADCAST_NAME_LENGTH = 80;
/** One send queues a message per person; this keeps it inside a minute's send budget. */
export const MAX_BROADCAST_MEMBERS = 100;
/** How many sent messages a list's own thread keeps on this device. */
export const MAX_BROADCAST_LOG = 200;

export interface BroadcastList {
  /** 32 lowercase hex characters, made by the device that created the list. */
  id: string;
  name: string;
  memberIds: string[];
  /** ISO 8601. A device keeps whichever copy of a list is newer. */
  updatedAt: string;
  /** The list was deleted: kept as a marker so an older copy from another device does not bring it back. */
  deleted?: true;
}

/** A message sent to a list, as the sending device remembers it. Not synced: each copy is a message of its own. */
export interface BroadcastSent {
  id: string;
  body: string;
  at: string;
  /** Who it went to, and the message it is in their direct chat. */
  copies: { userId: string; conversationId: string; messageId: string }[];
  /** People on the list it could not be sent to (they left the workspace, or the chat is blocked). */
  failed: string[];
}

const LISTS = "broadcast-lists";
const logKey = (listId: string) => `broadcast-sent:${listId}`;
const ID = /^[0-9a-f]{32}$/;

export function parseBroadcastList(value: unknown): BroadcastList | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !ID.test(v.id)) return null;
  if (typeof v.name !== "string" || v.name.length > MAX_BROADCAST_NAME_LENGTH) return null;
  if (typeof v.updatedAt !== "string" || Number.isNaN(Date.parse(v.updatedAt))) return null;
  const ids = v.memberIds;
  if (!Array.isArray(ids) || ids.length > MAX_BROADCAST_MEMBERS) return null;
  if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)) return null;
  const deleted = v.deleted === true;
  if (!deleted && (v.name.trim().length === 0 || ids.length === 0)) return null;
  return { id: v.id, name: v.name, memberIds: [...new Set(ids as string[])], updatedAt: v.updatedAt, ...(deleted ? { deleted: true as const } : {}) };
}

/** Every list this device holds, deleted ones (markers) included. */
function allLists(store: Pick<MessageStore, "setting">): BroadcastList[] {
  const stored = store.setting(LISTS);
  if (!Array.isArray(stored)) return [];
  return stored.map(parseBroadcastList).filter((list): list is BroadcastList => list !== null);
}

/** The member's lists, by name. */
export function broadcastLists(store: Pick<MessageStore, "setting">): BroadcastList[] {
  return allLists(store)
    .filter((list) => !list.deleted)
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

export function broadcastList(store: Pick<MessageStore, "setting">, id: string): BroadcastList | null {
  return broadcastLists(store).find((list) => list.id === id) ?? null;
}

function withList(store: Pick<MessageStore, "setting">, list: BroadcastList): NonNullable<StoreChanges["settings"]> {
  return { [LISTS]: [...allLists(store).filter((other) => other.id !== list.id), list] };
}

/** A list as another of this member's devices sent it: taken if newer than this device's copy. */
export function receivedBroadcastList(store: Pick<MessageStore, "setting">, list: BroadcastList): StoreChanges["settings"] | null {
  const mine = allLists(store).find((other) => other.id === list.id);
  if (mine && mine.updatedAt >= list.updatedAt) return null;
  return { ...withList(store, list), ...(list.deleted ? { [logKey(list.id)]: null } : {}) };
}

/** What the sending device remembers of the messages it sent to a list, oldest first. */
export function broadcastSent(store: Pick<MessageStore, "setting">, listId: string): BroadcastSent[] {
  const stored = store.setting(logKey(listId));
  return Array.isArray(stored) ? (stored as BroadcastSent[]) : [];
}

export interface BroadcastHost {
  readonly userId: string;
  readonly store: MessageStore;
  now(): number;
  newId(): string;
  serial<T>(work: () => Promise<T>): Promise<T>;
}

function clean(name: string, memberIds: readonly string[], selfId: string): { name: string; memberIds: string[] } {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_BROADCAST_NAME_LENGTH) throw new Error(t("broadcast.aListsNameHas1To", { max: MAX_BROADCAST_NAME_LENGTH }));
  const ids = [...new Set(memberIds.filter((id) => id && id !== selfId))];
  if (ids.length === 0) throw new Error(t("broadcast.chooseAtLeastOnePersonFor"));
  if (ids.length > MAX_BROADCAST_MEMBERS) throw new Error(t("broadcast.aListHasAtMostPeople", { max: MAX_BROADCAST_MEMBERS }));
  return { name: trimmed, memberIds: ids };
}

/** Create a list, or change its name or people. Resolves to the list as stored, for the caller to sync. */
export async function saveBroadcastList(host: BroadcastHost, input: { id?: string; name: string; memberIds: readonly string[] }): Promise<BroadcastList> {
  const fields = clean(input.name, input.memberIds, host.userId);
  return host.serial(async () => {
    if (input.id && !broadcastList(host.store, input.id)) throw new Error(t("broadcast.thatListIsNotOnThis"));
    const list: BroadcastList = { id: input.id ?? host.newId(), ...fields, updatedAt: new Date(host.now()).toISOString() };
    await host.store.commit({ settings: withList(host.store, list) });
    return list;
  });
}

/** Delete a list and this device's record of what was sent to it. The messages stay in each person's chat. */
export async function deleteBroadcastList(host: BroadcastHost, id: string): Promise<BroadcastList | null> {
  return host.serial(async () => {
    const existing = broadcastList(host.store, id);
    if (!existing) return null;
    const marker: BroadcastList = { id, name: "", memberIds: [], updatedAt: new Date(host.now()).toISOString(), deleted: true };
    await host.store.commit({ settings: { ...withList(host.store, marker), [logKey(id)]: null } });
    return marker;
  });
}

/** What a messenger needs to send a broadcast with. */
export interface BroadcastMessenger {
  openDirect(userId: string): Promise<ConversationRecord>;
  sendText(conversationId: string, text: string): Promise<StoredMessage>;
}

/**
 * Send one message to everyone on a list: a separate direct message to each,
 * queued like any other. Someone it cannot be sent to (they left the
 * workspace) is skipped and named in the result. Throws if it reached nobody.
 */
export async function sendBroadcast(host: BroadcastHost, messenger: BroadcastMessenger, listId: string, text: string): Promise<BroadcastSent> {
  const list = broadcastList(host.store, listId);
  if (!list) throw new Error(t("broadcast.thatListIsNotOnThis"));
  const body = text.trim();
  if (!body) throw new Error(t("broadcast.aMessageNeedsSomeText"));
  const copies: BroadcastSent["copies"] = [];
  const failed: string[] = [];
  for (const userId of list.memberIds) {
    try {
      const conversation = await messenger.openDirect(userId);
      const message = await messenger.sendText(conversation.id, body);
      copies.push({ userId, conversationId: conversation.id, messageId: message.id });
    } catch {
      failed.push(userId);
    }
  }
  if (copies.length === 0) throw new Error(t("broadcast.theMessageCouldNotBeSent"));
  const sent: BroadcastSent = { id: host.newId(), body, at: new Date(host.now()).toISOString(), copies, failed };
  await host.serial(async () => {
    // The list may have been deleted while the copies were being queued.
    if (!broadcastList(host.store, listId)) return;
    const log = [...broadcastSent(host.store, listId), sent].slice(-MAX_BROADCAST_LOG);
    await host.store.commit({ settings: { [logKey(listId)]: log } });
  });
  return sent;
}
