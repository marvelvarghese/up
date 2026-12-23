/**
 * The wire kinds the message actions add (up-actions; design:
 * specs/epics/up-actions/design.md). Each travels inside the ciphertext like
 * any other payload (../wire.ts), so the server learns nothing new, and a
 * client that does not know a kind acks and ignores it.
 *
 *   { v: 1, kind: "edit",   id, conversationId, sentAt, targetId, body }   (AC-1)
 *   { v: 1, kind: "delete", id, conversationId, sentAt, targetId }         (AC-2)
 *   { v: 1, kind: "star",   id, conversationId, sentAt, targetId, starred }   (AC-4, own devices only)
 *   { v: 1, kind: "poll-vote", id, conversationId, sentAt, pollId, options }  (AC-7)
 *
 * and the optional fields they add to a `text` payload, for things that are
 * themselves messages (an older client shows the body):
 *
 *   forwarded: true      the message was passed on from another chat      (AC-3)
 *   mentions, mentionSpans   the members "@Name" in the body names         (AC-6)
 *   poll                 a question with 2 to 12 options                 (AC-7)
 *
 * This file imports only types from ../wire.ts, which calls `decodeAction`
 * for the kinds it does not know itself and `decodeTextExtras` for a text.
 */
import { decodeStatusReply, pickStatusReply, type StatusReplyExtra } from "../groups/status-reply";

interface Base {
  v: 1;
  id: string;
  conversationId: string;
  sentAt: string;
}

/**
 * What the actions add to a text message. The same fields are on the wire
 * (`TextPayload`) and in the store (`StoredMessage`).
 */
export interface TextExtras extends StatusReplyExtra {
  /** Passed on from another chat: the bubble says "Forwarded" (AC-3). */
  forwarded?: boolean;
  /** The members this message mentions: ids, each once, in order of first mention (AC-6). */
  mentions?: string[];
  /** Where each "@Name" is in the body: [index into `mentions`, start, length], in UTF-16 code units (AC-6). */
  mentionSpans?: [number, number, number][];
  /** The message is a poll (AC-7). The body says the same in plain text, for a client that does not know polls. */
  poll?: Poll;
}

/** A question put to a chat (AC-7). */
export interface Poll {
  question: string;
  /** 2 to 12 options, each different. */
  options: string[];
  /** Several options may be chosen; otherwise one. */
  multiple: boolean;
}

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 12;
export const POLL_MAX_QUESTION_LENGTH = 300;
export const POLL_MAX_OPTION_LENGTH = 100;

/** A poll as it may be sent, or null with the reason it may not. */
export function validPoll(raw: unknown): Poll | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.question !== "string" || r.question.trim() === "" || r.question.length > POLL_MAX_QUESTION_LENGTH) return null;
  if (!Array.isArray(r.options) || r.options.length < POLL_MIN_OPTIONS || r.options.length > POLL_MAX_OPTIONS) return null;
  if (!r.options.every((option) => typeof option === "string" && option.trim() !== "" && option.length <= POLL_MAX_OPTION_LENGTH)) return null;
  const options = r.options as string[];
  if (new Set(options.map((option) => option.trim().toLowerCase())).size !== options.length) return null;
  if (typeof r.multiple !== "boolean") return null;
  return { question: r.question, options: [...options], multiple: r.multiple };
}

/**
 * What the store keeps on a message beyond what travels: the same extras,
 * and what this device has gathered about them since.
 */
export interface StoredExtras extends TextExtras {
  /**
   * A poll's votes as this device has received them (AC-7): each voter's
   * whole current choice (indexes into `poll.options`; empty: withdrawn) and
   * when they made it, by their own clock.
   */
  pollVotes?: Record<string, { options: number[]; at: string }>;
}

/** Read the extras of a `text` payload; `fail` throws for a malformed one. */
export function decodeTextExtras(r: Record<string, unknown>, fail: (message: string) => never): TextExtras {
  const extras: TextExtras = {};
  if (r.forwarded !== undefined && r.forwarded !== null) {
    if (typeof r.forwarded !== "boolean") fail("bad forwarded");
    if (r.forwarded) extras.forwarded = true;
  }
  if (r.mentions !== undefined && r.mentions !== null) {
    const ids = r.mentions;
    if (!Array.isArray(ids) || ids.length > 50 || !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 80)) fail("bad mentions");
    const mentions = ids as string[];
    if (new Set(mentions).size !== mentions.length) fail("bad mentions");
    const bodyLength = typeof r.body === "string" ? r.body.length : 0;
    const spans: [number, number, number][] = [];
    if (r.mentionSpans !== undefined && r.mentionSpans !== null) {
      if (!Array.isArray(r.mentionSpans) || r.mentionSpans.length > 100) fail("bad mention spans");
      let end = 0;
      for (const raw of r.mentionSpans as unknown[]) {
        if (!Array.isArray(raw) || raw.length !== 3 || !raw.every((n) => Number.isInteger(n) && (n as number) >= 0)) fail("bad mention span");
        const [index, start, length] = raw as [number, number, number];
        if (index >= mentions.length || length < 1 || start < end || start + length > bodyLength) fail("bad mention span");
        end = start + length;
        spans.push([index, start, length]);
      }
    }
    if (mentions.length > 0) {
      extras.mentions = [...mentions];
      if (spans.length > 0) extras.mentionSpans = spans;
    }
  }
  if (r.poll !== undefined && r.poll !== null) {
    const poll = validPoll(r.poll);
    if (!poll) fail("bad poll");
    extras.poll = poll as Poll;
  }
  // up-groups GR-4: an answer to a Status (groups/status-reply.ts).
  return { ...extras, ...decodeStatusReply(r, fail) };
}

/** The extras of a payload or a stored message, to copy onto the other. */
export function pickTextExtras(from: TextExtras): TextExtras {
  return {
    ...(from.forwarded ? { forwarded: true } : {}),
    ...(from.mentions?.length ? { mentions: [...from.mentions] } : {}),
    ...(from.mentions?.length && from.mentionSpans?.length ? { mentionSpans: from.mentionSpans.map((span) => [...span] as [number, number, number]) } : {}),
    ...(from.poll ? { poll: { question: from.poll.question, options: [...from.poll.options], multiple: from.poll.multiple } } : {}),
    // up-groups GR-4: an answer to a Status.
    ...pickStatusReply(from),
  };
}

/** The same cap as a text message's body (../wire.ts `MAX_TEXT_LENGTH`). */
const MAX_BODY_LENGTH = 16_000;
const ID = /^[0-9a-f]{32}$/;

/** The sender corrects the text of a message they sent (AC-1). */
export interface EditPayload extends Base {
  kind: "edit";
  /** The client message id of the message being corrected. */
  targetId: string;
  /** The whole new text. */
  body: string;
}

/** Take a message back from every device: its sender, or an admin of the group (AC-2). */
export interface DeletePayload extends Base {
  kind: "delete";
  /** The client message id of the message being deleted. */
  targetId: string;
}

/**
 * A member starred or unstarred a message (AC-4). Sent to the member's own
 * other devices only (the send is marked `ownDevicesOnly`, as up-flow's
 * chat notes are), so nobody else in the chat receives it; a device applies
 * one only when it came from its own member.
 */
export interface StarPayload extends Base {
  kind: "star";
  /** The client message id of the starred message, in this payload's conversation. */
  targetId: string;
  starred: boolean;
}

/**
 * A member's vote in a poll (AC-7): their whole current choice, so changing
 * a vote is sending a new one, and no vote is counted twice.
 */
export interface PollVotePayload extends Base {
  kind: "poll-vote";
  /** The client message id of the poll. */
  pollId: string;
  /** Indexes into the poll's options, each once. Empty: the vote is withdrawn. */
  options: number[];
}

export type ActionPayload = EditPayload | DeletePayload | StarPayload | PollVotePayload;

const ACTION_KINDS: ReadonlySet<string> = new Set<ActionPayload["kind"]>(["edit", "delete", "star", "poll-vote"]);

export function isActionKind(kind: string): kind is ActionPayload["kind"] {
  return ACTION_KINDS.has(kind);
}

/** Kinds that go to the sender's own other devices only (the request is marked `ownDevicesOnly`). */
export function isOwnDevicesKind(kind: string): boolean {
  return kind === "star";
}

export function isActionPayload(payload: { kind: string }): payload is ActionPayload {
  return isActionKind(payload.kind);
}

/**
 * Read one of this file's kinds from a decoded envelope. Returns null for a
 * kind that is not one of them; calls `fail` (which throws ../wire.ts's
 * `WireError`) for one that is but is malformed.
 */
export function decodeAction(r: Record<string, unknown>, base: Base, fail: (message: string) => never): ActionPayload | null {
  if (r.kind === "edit") {
    if (typeof r.targetId !== "string" || !ID.test(r.targetId)) fail("bad edit targetId");
    if (typeof r.body !== "string" || r.body.length === 0 || r.body.length > MAX_BODY_LENGTH) fail("bad edit body");
    return { ...base, kind: "edit", targetId: r.targetId as string, body: r.body as string };
  }
  if (r.kind === "delete") {
    if (typeof r.targetId !== "string" || !ID.test(r.targetId)) fail("bad delete targetId");
    return { ...base, kind: "delete", targetId: r.targetId as string };
  }
  if (r.kind === "star") {
    if (typeof r.targetId !== "string" || !ID.test(r.targetId)) fail("bad star targetId");
    if (typeof r.starred !== "boolean") fail("bad star state");
    return { ...base, kind: "star", targetId: r.targetId as string, starred: r.starred as boolean };
  }
  if (r.kind === "poll-vote") {
    if (typeof r.pollId !== "string" || !ID.test(r.pollId)) fail("bad poll id");
    const options = r.options;
    if (
      !Array.isArray(options) ||
      options.length > POLL_MAX_OPTIONS ||
      !options.every((option) => Number.isInteger(option) && option >= 0 && option < POLL_MAX_OPTIONS) ||
      new Set(options).size !== options.length
    ) {
      fail("bad poll vote");
    }
    return { ...base, kind: "poll-vote", pollId: r.pollId as string, options: [...(options as number[])] };
  }
  return null;
}
