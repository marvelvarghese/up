/**
 * Blocking a person (up-safety SF-1).
 *
 * The block list is the server's (`messaging_blocks`): the server leaves a
 * blocked person's direct messages out of the blocker's Mailboxes, and every
 * device of the blocker reads the same list. Each device also keeps who is
 * blocked on the person's contact record in its sealed store, because the
 * device enforces the block too: it drops a blocked person's direct messages
 * whichever road they came by (the mesh never passes the server), shares no
 * new Status with them, and collapses their messages in shared groups.
 *
 * `isPersonBlocked` is the one question the rest of the app asks. Calls ask
 * it at ring time (the calls lane): `messenger.isPersonBlocked(userId)` on
 * the device, `blockersAmong` (messaging-worker, handlers/blocks.ts) on the
 * server.
 */

import { t } from "../../i18n";
import type { BlockedPerson } from "@saas/contracts/messaging";

/** The part of the API the block list needs. */
export interface BlockApi {
  listBlocks(): Promise<BlockedPerson[]>;
  putBlock(userId: string): Promise<BlockedPerson>;
  deleteBlock(userId: string): Promise<void>;
}

/** The part of the messenger the block list needs. */
export interface BlockTarget {
  blockedPeople(): string[];
  isPersonBlocked(userId: string): boolean;
  setPersonBlocked(userId: string, blocked: boolean): Promise<void>;
}

/**
 * Make this device's list the server's: someone blocked on another device is
 * blocked here, someone unblocked there is unblocked here. If the server
 * cannot be reached the device keeps what it has. Returns whether it synced.
 */
export async function syncBlocks(api: Pick<BlockApi, "listBlocks">, target: BlockTarget): Promise<boolean> {
  let listed: BlockedPerson[];
  try {
    listed = await api.listBlocks();
  } catch {
    return false;
  }
  const server = new Set(listed.map((block) => block.userId));
  for (const userId of target.blockedPeople()) if (!server.has(userId)) await target.setPersonBlocked(userId, false);
  for (const userId of server) if (!target.isPersonBlocked(userId)) await target.setPersonBlocked(userId, true);
  return true;
}

/**
 * Block: the server first, so the block holds on every device and against
 * the server's own delivery; then this device. Throws if the server could
 * not be told: a block that only one device knows would not stop delivery.
 */
export async function blockPerson(api: Pick<BlockApi, "putBlock">, target: BlockTarget, userId: string): Promise<void> {
  await api.putBlock(userId);
  await target.setPersonBlocked(userId, true);
}

export async function unblockPerson(api: Pick<BlockApi, "deleteBlock">, target: BlockTarget, userId: string): Promise<void> {
  await api.deleteBlock(userId);
  await target.setPersonBlocked(userId, false);
}

/** What a collapsed message from a blocked person says in a group. */
export const blockedMessageLabel = () => t("blocks.messageFromSomeoneYouBlocked");
