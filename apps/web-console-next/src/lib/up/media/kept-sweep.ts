/**
 * Kept media follows its message (up-media MD-6).
 *
 * The ciphertext this device keeps of a photo, a voice note or a file is
 * worth nothing once its message is gone, and must not outlive it: a
 * disappearing message that expired, a message deleted here, one deleted for
 * everyone (which leaves a stub without the attachment), a chat removed. The
 * message store is the record of what exists, so the rule is one sweep:
 * whatever is kept and no stored message carries is dropped. It runs shortly
 * after anything is removed or deleted for everyone, and once after start.
 *
 * `forgetKeptMedia` is the direct call for code that already knows the
 * attachment ids (the actions lane's delete for everyone, for one).
 */

import type { ConversationRecord, StoredMessage } from "../message-store";
import type { MessengerEvent } from "../messenger";
import type { KeptMedia } from "./kept-media";
import { scanChatMedia, type PagedMessages } from "./media-index";

/** Drop these attachments' kept ciphertext from this device. Never throws. */
export async function forgetKeptMedia(kept: Pick<KeptMedia, "delete">, attachmentIds: readonly string[]): Promise<void> {
  if (attachmentIds.length === 0) return;
  await kept.delete(attachmentIds).catch(() => undefined);
}

export interface MessageSource extends PagedMessages {
  conversations(): ConversationRecord[];
}

/** Every attachment id a stored message carries. */
export async function referencedAttachments(store: MessageSource): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const conversation of store.conversations()) {
    for (const id of (await scanChatMedia(store, conversation.id)).attachmentIds) ids.add(id);
  }
  return ids;
}

/** Something kept this recently may belong to a message that is being stored right now. */
export const KEPT_GRACE_MS = 10_000;

/**
 * Drop what is kept and no message carries. `dropped`: the ids removed;
 * `waiting`: how many are unreferenced but too new to judge yet.
 */
export async function sweepKeptMedia(
  kept: Pick<KeptMedia, "list" | "delete">,
  store: MessageSource,
  options: { now?: () => number; graceMs?: number } = {},
): Promise<{ dropped: string[]; waiting: number }> {
  const entries = await kept.list();
  if (entries.length === 0) return { dropped: [], waiting: 0 };
  const cutoff = (options.now ?? Date.now)() - (options.graceMs ?? KEPT_GRACE_MS);
  const referenced = await referencedAttachments(store);
  const loose = entries.filter((entry) => !referenced.has(entry.id));
  const dropped = loose.filter((entry) => entry.storedAt <= cutoff).map((entry) => entry.id);
  if (dropped.length) await kept.delete(dropped);
  return { dropped, waiting: loose.length - dropped.length };
}

/** Whether an event means a message's attachment may be gone. */
export function removesMedia(event: MessengerEvent): boolean {
  if (event.type === "removed") return true;
  return event.type === "messages" && event.messages.some((message: StoredMessage) => Boolean(message.deletedBy));
}

export interface KeptWatchOptions {
  /** How long after an event the sweep runs; further events in that time share it. */
  delayMs?: number;
  /** How long after the start the first sweep runs. */
  startDelayMs?: number;
  graceMs?: number;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/**
 * Sweep after start and after every removal the messenger reports. Returns
 * how to stop. A sweep that fails is simply tried at the next event.
 */
export function watchKeptMedia(
  messenger: { subscribe(listener: (event: MessengerEvent) => void): () => void; store: MessageSource },
  kept: Pick<KeptMedia, "list" | "delete">,
  options: KeptWatchOptions = {},
): () => void {
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let stopped = false;
  const schedule = (ms: number) => {
    if (stopped || timer !== null) return;
    timer = setTimer(() => {
      timer = null;
      if (stopped) return;
      void sweepKeptMedia(kept, messenger.store, {
        ...(options.now ? { now: options.now } : {}),
        ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
      })
        // Too new to judge: look again once the grace has passed.
        .then((result) => void (result.waiting > 0 && schedule(options.graceMs ?? KEPT_GRACE_MS)))
        .catch(() => undefined);
    }, ms);
  };
  const off = messenger.subscribe((event) => {
    if (removesMedia(event)) schedule(options.delayMs ?? 1_000);
  });
  schedule(options.startDelayMs ?? 5_000);
  return () => {
    stopped = true;
    off();
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}
