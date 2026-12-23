/**
 * Drafts (up-flow FL-3): text typed and not sent waits in its chat.
 *
 * A draft is kept on the chat's own record in the sealed message store, so
 * it is encrypted at rest like everything else, survives a reload and goes
 * with the store in a panic wipe. It never leaves the device: not to the
 * server, not to linked devices, and not into a backup.
 */
import type { ConversationRecord } from "../message-store";
import { MAX_TEXT_LENGTH } from "../wire";

export interface ChatDraft {
  text: string;
  /** When it was last changed. ISO 8601. */
  updatedAt: string;
}

/** How long typing rests before the draft is written (ms). */
export const DRAFT_SAVE_DELAY_MS = 300;

/** The draft's text, or "" when there is none. */
export function draftText(conversation: Pick<ConversationRecord, "draft"> | null | undefined): string {
  return conversation?.draft?.text ?? "";
}

export function hasDraft(conversation: Pick<ConversationRecord, "draft">): boolean {
  return draftText(conversation).trim() !== "";
}

/** The draft as the chat list shows it: one line. */
export function draftPreview(conversation: Pick<ConversationRecord, "draft">): string {
  return draftText(conversation).replace(/\s+/g, " ").trim().slice(0, 120);
}

/**
 * The record with `text` as its draft. Text that is empty or only spaces is
 * no draft. The same record comes back when nothing would change, so nothing
 * is written.
 */
export function applyDraft(conversation: ConversationRecord, text: string, at: string): ConversationRecord {
  const next = text.trim() === "" ? "" : text.slice(0, MAX_TEXT_LENGTH);
  if (next === draftText(conversation)) return conversation;
  if (next === "") {
    const { draft: _draft, ...rest } = conversation;
    void _draft;
    return rest;
  }
  return { ...conversation, draft: { text: next, updatedAt: at } };
}

/** A conversation as it leaves the device (a backup): without its draft. */
export function withoutDraft<T extends Pick<ConversationRecord, "draft">>(conversation: T): Omit<T, "draft"> {
  const { draft: _draft, ...rest } = conversation;
  void _draft;
  return rest;
}
