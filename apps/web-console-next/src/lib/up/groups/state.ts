/**
 * The group state up-groups adds, and the one way a change to it is sent:
 * a `group-state` payload with the whole state and the event that made it,
 * queued with its notice in one transaction.
 */
import { t } from "../../i18n";
import type { ConversationRecord, StoredMessage } from "../message-store";
import type { GroupEvent, GroupStatePayload } from "../wire";
import type { GroupHost } from "./host";
import { groupNoticeFields } from "./notices";
import { mayEditGroup } from "./settings";
import { MAX_GROUP_DESCRIPTION_LENGTH } from "./wire";

/** The up-groups fields of a state this device sends: every state carries them, so a member added later has them. */
export function stateExtras(conversation: ConversationRecord): Pick<GroupStatePayload, "description" | "settings"> {
  return {
    ...(conversation.groupDescription !== undefined ? { description: conversation.groupDescription } : {}),
    ...(conversation.groupSettings !== undefined ? { settings: conversation.groupSettings } : {}),
  };
}

/**
 * The up-groups fields of a state that arrived, for the stored conversation.
 * Called only for a state this device takes (groups/receive.ts): the
 * settings are an admin's to say (`apply: "all"`), the description anyone's
 * who may edit. A field the state does not carry (an older client's) is left
 * as it is.
 */
export function receivedStateExtras(
  current: ConversationRecord,
  payload: GroupStatePayload,
  fromSelf: boolean,
  apply: "all" | "details" = "all",
): Pick<ConversationRecord, "groupDescription" | "groupDescriptionUnseen" | "groupSettings"> {
  const settings = apply === "all" && payload.settings ? { groupSettings: payload.settings } : {};
  if (payload.description === undefined || payload.description === (current.groupDescription ?? "")) return settings;
  return {
    ...settings,
    groupDescription: payload.description,
    // New to this member: shown under the group's name the next time they open the chat.
    groupDescriptionUnseen: !fromSelf && payload.description.length > 0,
  };
}

export interface QueuedState {
  conversation: ConversationRecord;
  notice: StoredMessage | null;
}

/**
 * Queue the group's whole state with `event`, inside the caller's `serial`.
 * `conversation` is the record as it should be stored (its revision is
 * raised here). `silent` sends the event without a notice on this device.
 * With no event (`null`) the state is sent as it stands, at the revision it
 * has: nothing changed, someone just needs it (an answer to a join, GR-3).
 */
export async function queueGroupState(
  host: GroupHost,
  conversation: ConversationRecord,
  event: GroupEvent | null,
  options: { silent?: boolean } = {},
): Promise<QueuedState> {
  const now = new Date(host.now()).toISOString();
  const id = host.newId();
  const name = conversation.groupName ?? t("common.group");
  const revision = event ? (conversation.groupStateRevision ?? 0) + 1 : Math.max(1, conversation.groupStateRevision ?? 1);
  let updated: ConversationRecord = { ...conversation, groupStateRevision: revision };
  let notice: StoredMessage | null = null;
  if (event && !options.silent) {
    notice = {
      id,
      conversationId: conversation.id,
      sortAt: now,
      kind: "group_event",
      senderUserId: host.userId,
      mine: true,
      sentAt: now,
      ...groupNoticeFields(event, name),
    };
    if (!updated.last || notice.sortAt >= updated.lastActivityAt) {
      updated = { ...updated, last: host.lastOf(notice), lastActivityAt: notice.sortAt };
    }
  }
  const payload: GroupStatePayload = {
    v: 1,
    kind: "group-state",
    id,
    conversationId: conversation.id,
    sentAt: now,
    revision,
    name,
    photo: conversation.groupPhoto ?? null,
    ...stateExtras(updated),
    ...(event ? { event } : {}),
  };
  await host.store.commit({
    ...(notice ? { messages: [notice] } : {}),
    conversations: [updated],
    outbox: [{ id, conversationId: conversation.id, createdAt: now, payload, attempt: null, tries: 0 }],
  });
  return { conversation: updated, notice };
}

function announce(host: GroupHost, queued: QueuedState): void {
  if (queued.notice) host.emit({ type: "messages", conversationId: queued.conversation.id, messages: [queued.notice] });
  host.emit({ type: "conversations" });
  host.pump();
}

function openGroup(host: GroupHost, conversationId: string): ConversationRecord {
  const conversation = host.store.conversation(conversationId);
  if (!conversation || conversation.kind !== "group" || conversation.left) throw new Error(t("state.thatGroupIsNotOpenOn"));
  return conversation;
}

/** Write, rewrite or clear ("") the group's description (GR-1: admins). */
export async function setGroupDescription(host: GroupHost, conversationId: string, text: string): Promise<void> {
  const description = text.trim();
  if (description.length > MAX_GROUP_DESCRIPTION_LENGTH) {
    throw new Error(t("state.aGroupDescriptionHasAtMost", { max: MAX_GROUP_DESCRIPTION_LENGTH }));
  }
  const queued = await host.serial(async () => {
    const conversation = openGroup(host, conversationId);
    if (!mayEditGroup(conversation, host.userId)) throw new Error(t("state.onlyGroupAdminsCanEditThe"));
    if (description === (conversation.groupDescription ?? "")) return null;
    return queueGroupState(
      host,
      { ...conversation, groupDescription: description, groupDescriptionUnseen: false },
      { type: description ? "description_changed" : "description_removed" },
    );
  });
  if (queued) announce(host, queued);
}

/** The member has seen the description under the group's name: it is not shown there again until it changes. */
export async function markGroupDescriptionSeen(host: GroupHost, conversationId: string): Promise<void> {
  const changed = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    if (!conversation?.groupDescriptionUnseen) return false;
    await host.store.commit({ conversations: [{ ...conversation, groupDescriptionUnseen: false }] });
    return true;
  });
  if (changed) host.emit({ type: "conversations" });
}

export { announce as announceGroupState };

/** The up-groups fields a conversation keeps when the server's copy is laid over it (`conversationFromServer`). */
export function keptGroupFields(
  existing: ConversationRecord | null,
): Pick<ConversationRecord, "groupDescription" | "groupDescriptionUnseen" | "groupSettings"> {
  return {
    ...(existing?.groupSettings !== undefined ? { groupSettings: existing.groupSettings } : {}),
    ...(existing?.groupDescription !== undefined ? { groupDescription: existing.groupDescription } : {}),
    ...(existing?.groupDescriptionUnseen !== undefined ? { groupDescriptionUnseen: existing.groupDescriptionUnseen } : {}),
  };
}
