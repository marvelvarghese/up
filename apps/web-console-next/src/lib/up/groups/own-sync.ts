/**
 * A note from one of a member's devices to their own other devices about
 * something that is theirs alone (GR-5, GR-6): who sees their Status, and
 * their broadcast lists. Encrypted like a message and sent with
 * `ownDevicesOnly`, so the server delivers it to the member's own devices
 * and to nobody else, and learns only that such a note was sent.
 *
 *   { v: 1, kind: "own-sync", id, conversationId, sentAt, change }
 *   change: { type: "status-audience", setting, updatedAt }
 *         | { type: "broadcast-list", list }
 *
 * It rides in whichever conversation the member was last active in: the
 * server's route needs one, and that choice says nothing about the note. A
 * device applies a note only when its sender is its own member, and only if
 * it is newer than what the device holds. A client older than GR-6, or a
 * `change.type` this one does not know, makes it an unknown kind: acked,
 * ignored.
 */
import { ownOtherDevices } from "../flow/chat-sync";
import type { ConversationRecord, MessageStore, StoreChanges } from "../message-store";
import { deleteBroadcastList, parseBroadcastList, receivedBroadcastList, saveBroadcastList, type BroadcastList } from "./broadcast";
import type { GroupHost } from "./host";
import { STATUS_AUDIENCE_SETTING, parseStatusAudience, saveStatusAudience, type StatusAudienceSetting } from "./status-audience";

export type OwnSyncChange =
  | { type: "status-audience"; setting: StatusAudienceSetting; updatedAt: string }
  | { type: "broadcast-list"; list: BroadcastList };

export interface OwnSyncPayload {
  v: 1;
  kind: "own-sync";
  id: string;
  conversationId: string;
  sentAt: string;
  change: OwnSyncChange;
}

const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** Read an `own-sync` payload; null for another kind or a change this client does not know. */
export function decodeOwnSync(r: Record<string, unknown>, base: Pick<OwnSyncPayload, "v" | "id" | "conversationId" | "sentAt">): OwnSyncPayload | null {
  if (r.kind !== "own-sync" || !r.change || typeof r.change !== "object") return null;
  const c = r.change as Record<string, unknown>;
  if (c.type === "status-audience" && isTime(c.updatedAt)) {
    return { ...base, kind: "own-sync", change: { type: "status-audience", setting: parseStatusAudience(c.setting), updatedAt: c.updatedAt } };
  }
  if (c.type === "broadcast-list") {
    const list = parseBroadcastList(c.list);
    if (list) return { ...base, kind: "own-sync", change: { type: "broadcast-list", list } };
  }
  return null;
}

/** When this device's copy of the Status audience was last set. */
const AUDIENCE_AT = `${STATUS_AUDIENCE_SETTING}:at`;

export function statusAudienceSetAt(store: Pick<MessageStore, "setting">): string {
  const at = store.setting(AUDIENCE_AT);
  return typeof at === "string" ? at : "";
}

/** What a note that arrived changes in this device's store; null if it is not newer than what is here. */
export function applyOwnSync(store: Pick<MessageStore, "setting">, change: OwnSyncChange): StoreChanges["settings"] | null {
  if (change.type === "status-audience") {
    if (change.updatedAt <= statusAudienceSetAt(store)) return null;
    return { [STATUS_AUDIENCE_SETTING]: change.setting, [AUDIENCE_AT]: change.updatedAt };
  }
  return receivedBroadcastList(store, change.list);
}

/** The conversation a note rides in: the one this member was last active in. */
function carrier(store: Pick<MessageStore, "conversations">): ConversationRecord | null {
  const open = store.conversations().filter((conversation) => !conversation.left);
  open.sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1));
  return open[0] ?? null;
}

/**
 * Tell this member's other devices. Best effort: nothing is queued when
 * there is no conversation to carry it or no other device to tell, and a
 * note the server keeps refusing is dropped by the outbox like a chat note.
 */
export async function sendOwnSync(host: GroupHost, change: OwnSyncChange): Promise<void> {
  let conversation = carrier(host.store);
  if (!conversation) return;
  if (conversation.devices === null) {
    await host.primeDevices(conversation.id).catch(() => undefined);
    conversation = host.store.conversation(conversation.id);
  }
  if (!conversation || conversation.left) return;
  if (conversation.devices !== null && ownOtherDevices(conversation.devices, host.userId, host.deviceId).length === 0) return;
  const conversationId = conversation.id;
  await host.serial(async () => {
    const id = host.newId();
    const now = new Date(host.now()).toISOString();
    const payload: OwnSyncPayload = { v: 1, kind: "own-sync", id, conversationId, sentAt: now, change };
    await host.store.commit({ outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }] });
  });
  host.pump();
}

// -- Changing something here and telling the member's other devices -------------------

/** Create or change a broadcast list on this device, and tell the member's other devices. */
export async function saveBroadcastListEverywhere(host: GroupHost, input: { id?: string; name: string; memberIds: readonly string[] }): Promise<BroadcastList> {
  const list = await saveBroadcastList(host, input);
  await sendOwnSync(host, { type: "broadcast-list", list }).catch(() => undefined);
  return list;
}

/** Delete a broadcast list on this device and on the member's other devices. */
export async function deleteBroadcastListEverywhere(host: GroupHost, id: string): Promise<void> {
  const marker = await deleteBroadcastList(host, id);
  if (marker) await sendOwnSync(host, { type: "broadcast-list", list: marker }).catch(() => undefined);
}

/** Choose who sees this member's Status, here and on their other devices. */
export async function setStatusAudienceEverywhere(host: GroupHost, setting: StatusAudienceSetting): Promise<StatusAudienceSetting> {
  const updatedAt = new Date(host.now()).toISOString();
  const stored = await host.serial(() => saveStatusAudience(host.store, setting, updatedAt));
  await sendOwnSync(host, { type: "status-audience", setting: stored, updatedAt }).catch(() => undefined);
  return stored;
}
