/**
 * Who a group's admins are (GR-1).
 *
 * THE SERVER HOLDS THE ROLES (`PUT …/conversations/{cnv}/roles`), and a
 * device takes them only from the server: from the answer to its own change,
 * from `GET …/conversations/{cnv}`, from the conversations list. What travels
 * between members, encrypted, is the `admins_changed` event: a notice for the
 * thread and a prompt to read the server's list again. A device words the
 * notice only as far as the server's list bears it out (groups/receive.ts).
 */
import { t } from "../../i18n";
import type { ConversationRecord } from "../message-store";
import type { GroupHost } from "./host";
import { announceGroupState, queueGroupState } from "./state";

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
  if (!host.updateRoles) throw new Error(t("roles.changingAGroupsAdminsIsNot"));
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
    if (!options.successor) throw new Error(t("roles.chooseWhoBecomesTheGroupsAdmin"));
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

/** When a device looks at the server's list again after "Ben left the group", in ms after the notice. */
export const LEFT_RECHECK_MS = [1500, 4000, 10_000];

/**
 * A member's "left the group" arrives BEFORE they are off the server's list:
 * the leaving device announces first, because the server takes nothing from
 * someone who has left. A sync made at once can therefore still show them.
 * So the device reads the server's copy of the conversation again, a few
 * times, until the leaver is gone from it (or it gives up: the next sync,
 * or a 409 on the next send, settles it as before).
 */
export function confirmMemberLeft(host: GroupHost, conversationId: string, userId: string, attempt = 0): void {
  const wait = LEFT_RECHECK_MS[attempt];
  if (wait === undefined) return;
  host.later(() => {
    void (async () => {
      let gone = false;
      try {
        const { conversation: fromServer } = await host.getConversation(conversationId);
        gone = !fromServer.members.some((member) => member.userId === userId);
        if (gone) {
          const changed = await host.serial(async () => {
            const existing = host.store.conversation(conversationId);
            if (!existing || existing.left || !existing.memberIds.includes(userId)) return false;
            await host.store.commit({ conversations: [host.merge(fromServer, existing)] });
            return true;
          });
          if (changed) host.emit({ type: "conversations" });
        }
      } catch {
        // Offline, or this member is no longer in the group either: nothing to learn here.
        return;
      }
      if (!gone) confirmMemberLeft(host, conversationId, userId, attempt + 1);
    })();
  }, attempt === 0 ? wait : wait - LEFT_RECHECK_MS[attempt - 1]!);
}
