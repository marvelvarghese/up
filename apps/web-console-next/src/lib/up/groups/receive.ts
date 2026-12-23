/**
 * What a device does with a group state, and with a post, that arrives from
 * another member: hold it against the group's settings and the roles THE
 * SERVER holds (design §1 rule 4, §3.2, §4). Runs inside the receive queue.
 *
 * A device's copy of the roles can be behind (an admin was made a minute
 * ago). So before it refuses something for want of a role, it reads the
 * server's copy of the conversation, at most once a minute per conversation;
 * an `admins_changed` event always reads it, because that is how a device
 * learns the new roles.
 */
import type { ConversationRecord, MessageStore } from "../message-store";
import type { GroupEvent, GroupStatePayload, UnknownPayload, WirePayload } from "../wire";
import type { GroupHost } from "./host";
import { noteJoinAnswered } from "./invite";
import { groupSettings, holdsAsAdmin, mayEditGroup, mayPost } from "./settings";

/** How often one conversation's roles are read again to settle a doubt. */
export const ROLE_REFRESH_MS = 60_000;

const lastRefresh = new WeakMap<MessageStore, Map<string, number>>();

async function refreshRoles(host: GroupHost, conversation: ConversationRecord, force = false): Promise<{ conversation: ConversationRecord; fresh: boolean }> {
  let times = lastRefresh.get(host.store);
  if (!times) lastRefresh.set(host.store, (times = new Map()));
  const last = times.get(conversation.id);
  if (!force && last !== undefined && host.now() - last < ROLE_REFRESH_MS) return { conversation, fresh: false };
  times.set(conversation.id, host.now());
  try {
    const { conversation: fromServer } = await host.getConversation(conversation.id);
    return { conversation: host.merge(fromServer, conversation), fresh: true };
  } catch {
    // Offline, or no longer in the group: this device's copy is what there is.
    return { conversation, fresh: false };
  }
}

export interface CheckedState {
  conversation: ConversationRecord;
  /**
   * How much of the state this device takes: everything (an admin's), the
   * name, photo and description (a member's, where everyone may edit), or
   * nothing.
   */
  apply: "all" | "details" | "none";
  /** The event as far as it holds, or null: no notice, nothing follows from it. */
  event: GroupEvent | null;
}

/** Hold a received group state against the settings and the server's roles. */
export async function checkGroupState(
  host: GroupHost,
  current: ConversationRecord,
  payload: GroupStatePayload,
  senderUserId: string,
): Promise<CheckedState> {
  let conversation = current;
  let fresh = false;
  const event = payload.event ?? null;

  if (event?.type === "admins_changed") {
    ({ conversation, fresh } = await refreshRoles(host, conversation, true));
  } else if (event?.type === "joined_by_link") {
    // The member list changed: the server's copy says whether the sender is in it.
    ({ conversation, fresh } = await refreshRoles(host, conversation, true));
  } else if (!holdsAsAdmin(conversation, senderUserId) && event?.type !== "member_left") {
    // Its sender is not an admin as far as this device knows, and that may decide something.
    ({ conversation, fresh } = await refreshRoles(host, conversation));
  }

  const admin = holdsAsAdmin(conversation, senderUserId);
  // Someone arriving or going says nothing about the group: their state is not taken (a newcomer's is the link's).
  const coming = event?.type === "joined_by_link" || event?.type === "member_left";
  const apply: CheckedState["apply"] = coming ? "none" : admin ? "all" : mayEditGroup(conversation, senderUserId) ? "details" : "none";
  if (!event) {
    if (admin) noteJoinAnswered(host, conversation.id);
    return { conversation, apply, event: null };
  }

  switch (event.type) {
    // What a member says of themselves.
    case "member_left":
      return { conversation, apply, event };
    case "joined_by_link":
      return { conversation, apply, event: conversation.memberIds.includes(senderUserId) ? event : null };
    // The details: whoever may edit.
    case "renamed":
    case "photo_changed":
    case "photo_removed":
    case "description_changed":
    case "description_removed":
      return { conversation, apply, event: apply === "none" ? null : event };
    // An admin's alone.
    case "created":
    case "members_added":
    case "members_removed":
    case "settings_changed":
      return { conversation, apply, event: admin ? event : null };
    case "admins_changed": {
      const roles = conversation.memberRoles ?? {};
      const steppedDown = event.demoted.includes(senderUserId) && roles[senderUserId] !== "admin";
      if (!admin && !steppedDown) return { conversation, apply, event: null };
      // Without the server's answer the notice stands on the sender being an admin here.
      if (!fresh) return { conversation, apply, event: admin ? event : null };
      const promoted = event.promoted.filter((id) => roles[id] === "admin");
      const demoted = event.demoted.filter((id) => roles[id] !== "admin");
      if (promoted.length + demoted.length === 0) return { conversation, apply, event: null };
      return { conversation, apply, event: { type: "admins_changed", promoted, demoted } };
    }
  }
}

/**
 * Whether a post (a `text`, or an `edit`, which rewrites one) from
 * `senderUserId` is taken. Where only admins may send, anyone else's is
 * acked and dropped: not stored, not shown, not counted.
 */
export async function checkPost(
  host: GroupHost,
  current: ConversationRecord,
  senderUserId: string,
): Promise<{ conversation: ConversationRecord; allowed: boolean }> {
  if (current.kind !== "group" || mayPost(current, senderUserId)) return { conversation: current, allowed: true };
  const { conversation } = await refreshRoles(host, current);
  return { conversation, allowed: mayPost(conversation, senderUserId) };
}

/** A post that is not taken, as the receive path handles a kind it does not know: acked, nothing stored. */
export function droppedPost(payload: WirePayload): UnknownPayload {
  return { v: 1, id: payload.id, conversationId: payload.conversationId, sentAt: payload.sentAt, kind: "unknown", sentKind: payload.kind };
}

/** For tests: forget when roles were last read. */
export function resetRoleRefresh(store: MessageStore): void {
  lastRefresh.delete(store);
}

export { groupSettings };
