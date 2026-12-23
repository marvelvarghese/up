/**
 * Knowing when a contact's devices change (up-safety SF-5).
 *
 * Two things a chat should say and did not:
 *
 * - **A new device.** Someone who links another device with the same
 *   identity keeps their security code, so nothing used to show. Each device
 *   now remembers which of a person's device ids it has seen (on the contact
 *   record, sealed with the rest) and writes "Ben linked a new device" in the
 *   direct chat the first time it sees another. The first list ever seen for
 *   a person is only remembered: there is nothing to compare it with.
 * - **A changed security code, in groups.** The notice used to go to the
 *   direct chat only. It now also goes to every group this device shares
 *   with that person, naming them.
 *
 * Both are things each device notices for itself from what the server
 * already tells it (device lists, prekey bundles, the key a message was
 * sealed with). Nothing new is sent to or kept by the server, and two
 * devices of one member may show a notice at different times.
 *
 * Notices are stored as data (a kind and whose it is) and worded where they
 * are drawn, as up-actions does.
 */

import type { ContactRecord, ConversationRecord, StoredMessage } from "../message-store";

/** A person's device ids this device has seen. Bounded, so a broken server cannot grow a contact without end. */
export const MAX_REMEMBERED_DEVICES = 64;

/**
 * What seeing `deviceIds` for a person means, given what was seen before.
 * `added` is empty the first time (nothing to compare with) and whenever
 * nothing is new. `devices` is what to remember now: everything seen so far,
 * so a device that goes and comes back is not announced twice.
 */
export function observeDevices(known: readonly string[] | undefined, deviceIds: readonly string[]): { devices: string[]; added: string[]; changed: boolean } {
  const seen = [...new Set(deviceIds)];
  if (known === undefined) return { devices: seen.slice(0, MAX_REMEMBERED_DEVICES), added: [], changed: seen.length > 0 };
  const before = new Set(known);
  const added = seen.filter((id) => !before.has(id));
  if (added.length === 0) return { devices: [...known], added: [], changed: false };
  // Newest kept if the bound is ever reached.
  return { devices: [...known, ...added].slice(-MAX_REMEMBERED_DEVICES), added, changed: true };
}

/** "Ben linked a new device", for the direct chat with them. */
export function deviceAddedNotice(conversationId: string, userId: string, at: string, id: string): StoredMessage {
  return { id: `dva_${id}`, conversationId, sortAt: at, kind: "device_added", senderUserId: userId, subjectUserId: userId, mine: false, sentAt: at };
}

/** The groups this device shares with `userId` and is still in: where a change of their security code is also said. */
export function sharedGroups(conversations: readonly ConversationRecord[], userId: string): ConversationRecord[] {
  return conversations.filter((conversation) => conversation.kind === "group" && !conversation.left && conversation.memberIds.includes(userId));
}

/** "Ben's security code changed", once for each shared group. */
export function groupIdentityNotices(conversations: readonly ConversationRecord[], userId: string, at: string, newId: () => string): StoredMessage[] {
  return sharedGroups(conversations, userId).map((conversation) => ({
    id: `idc_${newId()}`,
    conversationId: conversation.id,
    sortAt: at,
    kind: "identity_changed" as const,
    senderUserId: userId,
    subjectUserId: userId,
    mine: false,
    sentAt: at,
  }));
}

/** The contact with what was seen of their devices; a contact not known yet is started. */
export function withDevices(contact: ContactRecord | null, userId: string, devices: string[]): ContactRecord {
  return { ...(contact ?? { userId, identityKey: null, verified: false, change: null }), devices };
}
