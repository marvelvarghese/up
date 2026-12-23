/**
 * Who a group's admins are (GR-1).
 *
 * THE SERVER HOLDS THE ROLES (`PUT …/conversations/{cnv}/roles`), and a
 * device takes them only from the server: from the answer to its own change,
 * from `GET …/conversations/{cnv}`, from the conversations list. What travels
 * between members, encrypted, is the `admins_changed` event: a notice for the
 * thread and a prompt to read the server's list again. A device words the
 * notice only as far as the server's list bears it out.
 */
import type { ConversationRecord } from "../message-store";
import type { GroupEvent } from "../wire";
import type { GroupHost } from "./host";
import { announceGroupState, queueGroupState } from "./state";
import { isGroupsEvent, type GroupsEvent } from "./wire";

/** How long leaving waits for "Ben left" to be sent before going anyway. */
const FAREWELL_WAIT_MS = 5000;

export function isAdmin(conversation: ConversationRecord | null | undefined, userId: string): boolean {
  return conversation?.kind === "group" && conversation.memberRoles?.[userId] === "admin";
}

export function adminIds(conversation: ConversationRecord): string[] {
  return conversation.memberIds.filter((id) => conversation.memberRoles?.[id] === "admin");
}

/** The member is the group's only admin while it has other members: they name another before they go. */
export function mustNameSuccessor(conversation: ConversationRecord, userId: string): boolean {
  const admins = adminIds(conversation);
  return admins.length === 1 && admins[0] === userId && conversation.memberIds.some((id) => id !== userId);
}

/**
 * Make members admins and admins plain members (the caller included), then
 * tell the group. The server refuses a change that leaves no admin.
 */
export async function changeGroupAdmins(
  host: GroupHost,
  conversationId: string,
  change: { promote?: string[]; demote?: string[] },
): Promise<void> {
  if (!host.updateRoles) throw new Error("Changing a group's admins is not supported.");
  const promote = [...new Set(change.promote ?? [])];
  const demote = [...new Set(change.demote ?? [])];
  if (promote.length + demote.length === 0) return;
  const { conversation: fromServer } = await host.updateRoles(conversationId, { promote, demote });
  const queued = await host.serial(async () => {
    const existing = host.store.conversation(conversationId);
    if (!existing) return null;
    const merged = host.merge(fromServer, existing);
    // What the server's answer bears out, not what was asked: someone may have been an admin already.
    const was = existing.memberRoles ?? {};
    const promoted = promote.filter((id) => merged.memberRoles?.[id] === "admin" && was[id] !== "admin");
    const demoted = demote.filter((id) => merged.memberRoles?.[id] === "member" && was[id] === "admin");
    if (promoted.length + demoted.length === 0) {
      await host.store.commit({ conversations: [merged] });
      return { conversation: merged, notice: null };
    }
    return queueGroupState(host, merged, { type: "admins_changed", promoted, demoted });
  });
  if (queued) announceGroupState(host, queued);
}

/**
 * Leave a group. A member who is its only admin names who takes over first
 * (`successor`); the group is told both, and the leaving waits a moment for
 * that to be sent, because the server takes nothing from someone who left.
 */
export async function leaveGroup(host: GroupHost, conversationId: string, options: { successor?: string } = {}): Promise<void> {
  const conversation = host.store.conversation(conversationId);
  if (conversation && !conversation.left && mustNameSuccessor(conversation, host.userId)) {
    if (!options.successor) throw new Error("Choose who becomes the group's admin before you leave.");
    await changeGroupAdmins(host, conversationId, { promote: [options.successor], demote: [host.userId] });
  }
  await host.serial(async () => {
    const current = host.store.conversation(conversationId);
    if (!current || current.kind !== "group" || current.left) return;
    await queueGroupState(host, current, { type: "member_left" }, { silent: true });
  });
  host.pump();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([host.idle(), new Promise((done) => (timer = setTimeout(done, FAREWELL_WAIT_MS)))]);
  clearTimeout(timer);
  await host.leave(conversationId);
}

export interface CheckedEvent {
  conversation: ConversationRecord;
  /** The event as far as it is borne out, or null: no notice, nothing changed. */
  event: GroupEvent | null;
}

/**
 * An up-groups event that arrived in a group state, held against the
 * server's roles. Runs inside the receive queue; reads the server's copy of
 * the conversation when this device's copy cannot bear the event out (always
 * for `admins_changed`: this is how a device learns the new roles).
 */
export async function checkGroupsEvent(
  host: GroupHost,
  current: ConversationRecord,
  event: GroupsEvent,
  senderUserId: string,
): Promise<CheckedEvent> {
  let conversation = current;
  let fresh = false;
  const refresh = async (): Promise<void> => {
    try {
      const { conversation: fromServer } = await host.getConversation(current.id);
      conversation = host.merge(fromServer, conversation);
      fresh = true;
    } catch {
      // Offline, or no longer in the group: this device's copy is what there is.
    }
  };

  if (event.type === "admins_changed") {
    await refresh();
    const roles = conversation.memberRoles ?? {};
    const steppedDown = event.demoted.includes(senderUserId) && roles[senderUserId] !== "admin";
    if (!isAdmin(conversation, senderUserId) && !steppedDown) return { conversation, event: null };
    if (!fresh) return { conversation, event };
    const promoted = event.promoted.filter((id) => roles[id] === "admin");
    const demoted = event.demoted.filter((id) => roles[id] !== "admin");
    if (promoted.length + demoted.length === 0) return { conversation, event: null };
    return { conversation, event: { type: "admins_changed", promoted, demoted } };
  }

  // The description is an admin's to change.
  if (!isAdmin(conversation, senderUserId)) await refresh();
  return { conversation, event: isAdmin(conversation, senderUserId) ? event : null };
}

/** Hold a received event against the server's roles if it is one of up-groups'; any other event passes as it is. */
export async function checkGroupEvent(
  host: GroupHost,
  current: ConversationRecord,
  event: GroupEvent,
  senderUserId: string,
): Promise<CheckedEvent> {
  return isGroupsEvent(event) ? checkGroupsEvent(host, current, event, senderUserId) : { conversation: current, event };
}
