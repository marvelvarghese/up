/**
 * How a call is kept in a thread (up-calls CL-2; design §3.3): one notice
 * per call per device, stored as DATA on a message of kind "call" and worded
 * when it is drawn (./strings.ts), so no English sentence is stored and the
 * "reach" lane can translate what a thread shows.
 *
 * Each device makes its own notice from the call manager's log entry: a call
 * is not a message between devices, and a device that was away for the whole
 * call works the same entry out from the signals in its backlog.
 */
import type { StoredMessage } from "../message-store";
import type { CallDirection, CallLogEntry, CallOutcome } from "./call-manager";
import type { CallMedia } from "./wire";

export interface CallNotice {
  callId: string;
  media: CallMedia;
  direction: CallDirection;
  outcome: CallOutcome;
  /** Placed, answered or declined on another of this member's devices. */
  elsewhere: boolean;
  durationSeconds: number | null;
}

/** The stored message's id: the same for a call however often its entry is reported, so a notice is written once. */
export function callNoticeId(callId: string): string {
  return `call_${callId}`;
}

/** The thread's message for a call. `selfId`: this member. */
export function callNoticeMessage(entry: CallLogEntry, selfId: string): StoredMessage {
  const mine = entry.direction === "outgoing";
  return {
    id: callNoticeId(entry.callId),
    conversationId: entry.conversationId,
    sortAt: entry.at,
    sentAt: entry.at,
    kind: "call",
    senderUserId: mine ? selfId : entry.peerUserId,
    mine,
    call: {
      callId: entry.callId,
      media: entry.media,
      direction: entry.direction,
      outcome: entry.outcome,
      elsewhere: entry.elsewhere,
      durationSeconds: entry.durationSeconds,
    },
  };
}

/** A call the member did not take counts as something unread; every other call is already known to them. */
export function callCountsAsUnread(notice: Pick<CallNotice, "direction" | "outcome">): boolean {
  return notice.direction === "incoming" && notice.outcome === "missed";
}
