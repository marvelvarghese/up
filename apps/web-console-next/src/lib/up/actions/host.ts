/**
 * What the message actions (this folder) drive the messenger through: the
 * few private parts of `Messenger` an action needs, handed over as one object
 * (`messenger.actions`), so each action's logic lives here and messenger.ts
 * only calls it.
 */
import type { ReceivedEnvelope } from "@saas/contracts/messaging";
import type { ConversationRecord, MessageStore, OutboxRecord, StoredMessage } from "../message-store";
import type { MessengerEvent } from "../messenger";

export interface ActionHost {
  /** The member (`usr_…`). */
  readonly userId: string;
  /** This device (`dev_…`). */
  readonly deviceId: string;
  readonly store: MessageStore;
  now(): number;
  /** A fresh client message id. */
  newId(): string;
  /** Writes and receives go one at a time (the messenger's queue). */
  serial<T>(work: () => Promise<T>): Promise<T>;
  emit(event: MessengerEvent): void;
  /** Start sending what is in the outbox. */
  pump(): void;
  /** The chat list's record of a message. */
  lastOf(message: StoredMessage): ConversationRecord["last"];
  /** Delete attachments this member uploaded from the server; what fails is tried again on the sweep. */
  forgetAttachments(ids: string[]): void;
  /**
   * Start a fresh session with one device from a new prekey bundle, replacing
   * the one there (up-actions AC-9). False when it could not be done. Only
   * while a send is being prepared (the crypto is held then), never from
   * `receiveAction`.
   */
  renewSession(userId: string, deviceId: string): Promise<boolean>;
}

/** An action payload as it arrived: who sent it, when the server took it, and the conversation as it stands in this receive. */
export interface ReceivedAction {
  envelope: ReceivedEnvelope;
  /** From another of this member's own devices. */
  fromSelf: boolean;
  conversation: ConversationRecord;
}

/** What a received action changes. All of it is committed with the envelope id, in one transaction. */
export interface ActionOutcome {
  conversation: ConversationRecord;
  /** Messages to write and to tell the thread about. */
  messages: StoredMessage[];
  outbox?: OutboxRecord[];
  /** Outbox entries to drop (a send that is cancelled). */
  deleteOutbox?: string[];
  /** Attachments this member uploaded, to delete from the server once the change is stored. */
  forgetAttachments?: string[];
}

export const unchanged = (received: ReceivedAction): ActionOutcome => ({ conversation: received.conversation, messages: [] });
