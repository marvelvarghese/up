/**
 * What calls drive the messenger through (up-calls CL-1): the few private
 * parts of `Messenger` a call needs, handed over as one object
 * (`messenger.calls`), so the calls' logic lives in this folder and
 * messenger.ts only calls it. The same shape as actions/host.ts.
 */
import type { DeviceListEntry, SendMessageRequest, SendMessageResponse } from "@saas/contracts/messaging";
import type { ConversationRecord, StoredMessage } from "../message-store";
import type { CallPayload } from "./wire";

/** A call signal as it arrived, with who the server says sent it. */
export interface ReceivedCall {
  payload: CallPayload;
  senderUserId: string;
  /** `dev_…`. */
  senderDeviceId: string;
  senderDeviceNumber: number;
  /** From another of this member's own devices. */
  fromSelf: boolean;
  /** When the server took it (a stored signal), ISO 8601; null for an ephemeral one. */
  receivedAt: string | null;
}

export interface CallHost {
  /** The member (`usr_…`), this device (`dev_…`) and its libsignal number. */
  readonly userId: string;
  readonly deviceId: string;
  readonly deviceNumber: number;
  now(): number;
  /** A fresh 32-hex id. */
  newId(): string;
  conversation(conversationId: string): ConversationRecord | null;
  /** Sending to this conversation waits for the member to look at a changed security code. */
  blocked(conversation: ConversationRecord): boolean;
  /** The member has blocked this person (up-safety SF-1): their calls never ring here. */
  personBlocked(userId: string): boolean;
  /** Learn the conversation's device list if it is not known yet. */
  primeDevices(conversationId: string): Promise<void>;
  /** Encrypt a payload for every other device in the conversation's list, starting sessions as needed. */
  encrypt(conversation: ConversationRecord, payload: CallPayload): Promise<SendMessageRequest>;
  post(conversationId: string, body: SendMessageRequest): Promise<SendMessageResponse>;
  setDevices(conversationId: string, devices: DeviceListEntry[]): Promise<void>;
  /** Keep a call's notice in its thread, once per id. `unread`: it counts as something the member has not seen. */
  note(message: StoredMessage, unread: boolean): Promise<void>;
  /** Hear every call signal this device receives. One listener; returns how to stop. */
  listen(listener: (received: ReceivedCall) => void): () => void;
}
