/**
 * A group's settings (GR-2): who may send messages and who may change the
 * name, photo and description. They live in the encrypted group state; the
 * server holds none of it. EVERY DEVICE holds every other member to them:
 * the checks here are run on what arrives (groups/receive.ts), against the
 * roles the server vouches for, so a modified client that ignores a setting
 * is ignored by everyone else.
 */
import { t } from "../../i18n";
import type { ConversationRecord } from "../message-store";
import type { GroupHost } from "./host";
import { announceGroupState, queueGroupState } from "./state";
import type { GroupSettings } from "./wire";

/** A group that has never been given settings: how every group behaved before GR-2. */
export const DEFAULT_GROUP_SETTINGS: GroupSettings = { send: "everyone", edit: "admins" };

export function groupSettings(conversation: ConversationRecord): GroupSettings {
  return conversation.groupSettings ?? DEFAULT_GROUP_SETTINGS;
}

/**
 * Whether this device holds `userId` as an admin. A group whose roles it
 * has not learned yet (none at all) is not held against anyone.
 */
export function holdsAsAdmin(conversation: ConversationRecord, userId: string): boolean {
  const roles = conversation.memberRoles;
  return !roles || Object.keys(roles).length === 0 || roles[userId] === "admin";
}

/** Whether `userId` may send a message to the conversation, as far as its settings go. */
export function mayPost(conversation: ConversationRecord, userId: string): boolean {
  if (conversation.kind !== "group") return true;
  return groupSettings(conversation).send === "everyone" || holdsAsAdmin(conversation, userId);
}

/** Whether `userId` may change the group's name, photo and description. */
export function mayEditGroup(conversation: ConversationRecord, userId: string): boolean {
  if (conversation.kind !== "group") return false;
  return groupSettings(conversation).edit === "everyone" || holdsAsAdmin(conversation, userId);
}

/** Change who may send or who may edit (admins only), and tell the group. */
export async function setGroupSettings(host: GroupHost, conversationId: string, patch: Partial<GroupSettings>): Promise<void> {
  const queued = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    if (!conversation || conversation.kind !== "group" || conversation.left) throw new Error(t("settings.thatGroupIsNotOpenOn"));
    if (conversation.memberRoles?.[host.userId] !== "admin") throw new Error(t("settings.onlyGroupAdminsCanChangeThe"));
    const before = groupSettings(conversation);
    const after: GroupSettings = { send: patch.send ?? before.send, edit: patch.edit ?? before.edit };
    const sendChanged = after.send !== before.send;
    const editChanged = after.edit !== before.edit;
    if (!sendChanged && !editChanged) return null;
    return queueGroupState(
      host,
      { ...conversation, groupSettings: after },
      { type: "settings_changed", ...(sendChanged ? { send: after.send } : {}), ...(editChanged ? { edit: after.edit } : {}) },
    );
  });
  if (queued) announceGroupState(host, queued);
}
