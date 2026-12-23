/**
 * What up-groups (this folder) drives the messenger through: the few private
 * parts of `Messenger` it needs, handed over as one object
 * (`messenger.groups`), the way ../actions/host.ts does for message actions.
 */
import type { ConversationInvite, ConversationResponse, PublicConversation, UpdateConversationRolesRequest } from "@saas/contracts/messaging";
import type { ConversationRecord, MessageStore, StoredMessage } from "../message-store";
import type { MessengerEvent } from "../messenger";

export interface GroupHost {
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
  /** Resolves once nothing is being sent. */
  idle(): Promise<void>;
  /** The chat list's record of a message. */
  lastOf(message: StoredMessage): ConversationRecord["last"];
  /** The server's conversation laid over what this device holds of it (roles and members are the server's). */
  merge(conversation: PublicConversation, existing: ConversationRecord | null): ConversationRecord;
  /** The server's current copy of a conversation this member is in. */
  getConversation(conversationId: string): Promise<ConversationResponse>;
  /** Absent on a client built without the route. */
  updateRoles?: ((conversationId: string, body: UpdateConversationRolesRequest) => Promise<ConversationResponse>) | undefined;
  /** Leave the group on the server and mark it left here (`Messenger.leaveGroup`). */
  leave(conversationId: string): Promise<void>;
  /** Learn a conversation's device list from the server, if this device does not hold it. */
  primeDevices(conversationId: string): Promise<void>;
  /** Run something after a pause, unless the messenger has stopped by then. */
  later(work: () => void, ms: number): void;
  /** The group invite link's routes (GR-3). Absent on a client built without them. */
  invites?: GroupInviteApi | undefined;
}

export interface GroupInviteApi {
  /** The group's link, for an admin; null when it has none. */
  get(conversationId: string): Promise<ConversationInvite | null>;
  /** Make the link, or reset it. */
  reset(conversationId: string): Promise<ConversationInvite>;
  /** Turn the link off. */
  remove(conversationId: string): Promise<void>;
  join(conversationId: string, token: string): Promise<ConversationResponse>;
}
