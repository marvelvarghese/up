/**
 * Who has a message and who has read it (up-actions AC-5).
 *
 * Before AC-5 a message kept one `status`, and in a group the first receipt
 * from anyone set it. Now an own message keeps a line per recipient
 * (`StoredMessage.receipts`), started when it is sent with the members it
 * went to, and `status` is worked out from those lines:
 *
 *   two ticks        every recipient still in the chat has it;
 *   coloured ticks   and every one of them who sends read receipts has read it.
 *
 * A recipient who has turned read receipts off says so on their delivered
 * receipt (`reads: false`), so the ticks do not wait for a read that will
 * never be reported. In a direct chat there is one recipient and the ticks
 * mean what they always did.
 *
 * THE STORED FORMAT. An own message written from AC-5 on carries
 * `format: 2`: its `receipts` held a line for every recipient from the
 * moment it was sent, so the lines can be counted. A message stored before
 * has no `format`: it opens as it is, keeps the status it had, and goes on
 * following the old rule (a receipt moves it forward), while the receipts
 * that arrive from now on are recorded per person without being taken for
 * the whole list. Nothing is rewritten when the store opens.
 */
import type { ConversationRecord, MessageStatus, StoredMessage } from "../message-store";
import { statusRank } from "../message-store";

export interface RecipientState {
  /** When a device of theirs said it has the message (the server's time for that receipt). ISO 8601. */
  deliveredAt?: string;
  /** When they said they read it. ISO 8601. */
  readAt?: string;
  /** They do not send read receipts. */
  readsOff?: boolean;
}

export type Receipts = Record<string, RecipientState>;

/** The stored format of an own message whose `receipts` list every recipient. */
export const RECEIPTS_FORMAT = 2;

/** The lines a new message starts with: one per other member it is sent to. */
export function initialReceipts(conversation: ConversationRecord, selfId: string): Receipts {
  const receipts: Receipts = {};
  for (const userId of conversation.memberIds) if (userId !== selfId) receipts[userId] = {};
  return receipts;
}

/** What a message being sent now is stored with: the format mark and its recipients' lines. */
export function sentState(conversation: ConversationRecord, selfId: string): { format: typeof RECEIPTS_FORMAT; receipts: Receipts } {
  return { format: RECEIPTS_FORMAT, receipts: initialReceipts(conversation, selfId) };
}

/** The recipients whose state counts now: the ones the message went to who are still in the chat. */
export function countedRecipients(receipts: Receipts, conversation: Pick<ConversationRecord, "kind" | "memberIds">): string[] {
  const ids = Object.keys(receipts);
  if (conversation.kind !== "group") return ids;
  const members = new Set(conversation.memberIds);
  return ids.filter((userId) => members.has(userId));
}

/** What the ticks should say, from the per-recipient lines. Null: not everyone has it yet. */
export function statusFromReceipts(receipts: Receipts, conversation: Pick<ConversationRecord, "kind" | "memberIds">): "delivered" | "read" | null {
  const recipients = countedRecipients(receipts, conversation);
  if (recipients.length === 0) return null;
  if (!recipients.every((userId) => receipts[userId]!.deliveredAt || receipts[userId]!.readAt)) return null;
  const readers = recipients.filter((userId) => !receipts[userId]!.readsOff);
  return readers.length > 0 && readers.every((userId) => receipts[userId]!.readAt) ? "read" : "delivered";
}

export interface IncomingReceipt {
  /** The member the receipt comes from (the envelope's sender). */
  from: string;
  type: "delivered" | "read";
  /** The server's time for the receipt's envelope. */
  at: string;
  /** `false`: this member does not send read receipts. */
  reads?: boolean;
}

/**
 * Record a receipt on one of this member's own messages. Returns the message
 * to store, or null when the receipt says nothing new.
 */
export function applyReceipt(message: StoredMessage, conversation: Pick<ConversationRecord, "kind" | "memberIds">, receipt: IncomingReceipt): StoredMessage | null {
  if (!message.mine || message.status === "blocked") return null;
  const before = message.receipts?.[receipt.from] ?? {};
  const entry: RecipientState = { ...before };
  if (!entry.deliveredAt) entry.deliveredAt = receipt.at;
  if (receipt.type === "read" && !entry.readAt) entry.readAt = receipt.at;
  if (receipt.reads === false && !entry.readsOff) entry.readsOff = true;
  // A read receipt means they send them, whatever an earlier receipt said.
  if (receipt.type === "read" && entry.readsOff) delete entry.readsOff;

  const receipts: Receipts = { ...(message.receipts ?? {}), [receipt.from]: entry };
  // A message from before AC-5 has no line per recipient to count: the old rule.
  const counted = message.format === RECEIPTS_FORMAT;
  const wanted: MessageStatus | null = counted ? statusFromReceipts(receipts, conversation) : receipt.type === "read" ? "read" : "delivered";
  const forward = wanted !== null && (statusRank(message.status) < statusRank(wanted) || message.status === "failed");
  const same = before.deliveredAt === entry.deliveredAt && before.readAt === entry.readAt && Boolean(before.readsOff) === Boolean(entry.readsOff);
  if (same && !forward) return null;
  return { ...message, receipts, ...(forward ? { status: wanted } : {}) };
}

export interface RecipientRow {
  userId: string;
  deliveredAt: string | null;
  readAt: string | null;
  /** They do not send read receipts: "read" will not be reported. */
  readsOff: boolean;
  /** No longer in the group. */
  left: boolean;
}

/**
 * What Message info shows: a row per recipient. `known` is false for a
 * message stored before AC-5, whose rows are only the receipts that have
 * arrived since.
 */
export function messageInfo(message: StoredMessage, conversation: Pick<ConversationRecord, "kind" | "memberIds">): { known: boolean; rows: RecipientRow[] } {
  const receipts = message.receipts ?? {};
  const members = new Set(conversation.memberIds);
  const rows = Object.entries(receipts).map(([userId, state]) => ({
    userId,
    deliveredAt: state.deliveredAt ?? state.readAt ?? null,
    readAt: state.readAt ?? null,
    readsOff: Boolean(state.readsOff),
    left: conversation.kind === "group" && !members.has(userId),
  }));
  return { known: message.format === RECEIPTS_FORMAT, rows };
}
