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
 *   { v: 1, kind: "resend-request", id, conversationId, sentAt, to, at }      (AC-9)
 *   { v: 1, kind: "resend-skip", id, conversationId, sentAt }                 (AC-9)
 *
 * and the optional fields they add to a `text` payload, for things that are
 * themselves messages (an older client shows the body):
 *
 *   forwarded: true      the message was passed on from another chat      (AC-3)
 *   mentions, mentionSpans   the members "@Name" in the body names         (AC-6)
 *   poll                 a question with 2 to 12 options                 (AC-7)
 *   location             one point, with an optional label               (AC-8)
 *   contact              a member of the workspace                       (AC-8)
 *   resentFor            this is a message sent again, for the envelope the server took at that time   (AC-9)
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
  /** The message is a place (AC-8): one point, sent once. */
  location?: SharedLocation;
  /** The message is a member's contact card (AC-8). */
  contact?: SharedContact;
  /**
   * On the wire only (AC-9): this is a message sent again because a device
   * could not open it. The server's time for the envelope that would not
   * open (ISO 8601), so that device can put it where its placeholder is.
   */
  resentFor?: string;
  /** In the outbox only, never on the wire (AC-9): the one device the message is sent again for. */
  resentTo?: string;
}

/** A point on the map, as the sender's device gave it (AC-8). */
export interface SharedLocation {
  /** Degrees, -90 to 90. */
  latitude: number;
  /** Degrees, -180 to 180. */
  longitude: number;
  /** How sure the device was, in metres. */
  accuracyMeters?: number;
  /** What the sender called the place. */
  label?: string;
}

/** A member of the workspace, passed on as a card (AC-8). */
export interface SharedContact {
  userId: string;
  /** The name as the sender saw it, for a client that cannot look the member up. */
  name: string;
}

export const LOCATION_MAX_LABEL_LENGTH = 100;
const CONTACT_MAX_NAME_LENGTH = 120;

/** A location as it may be sent, or null. */
export function validLocation(raw: unknown): SharedLocation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const inRange = (value: unknown, limit: number): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
  if (!inRange(r.latitude, 90) || !inRange(r.longitude, 180)) return null;
  const location: SharedLocation = { latitude: r.latitude, longitude: r.longitude };
  if (r.accuracyMeters !== undefined && r.accuracyMeters !== null) {
    if (typeof r.accuracyMeters !== "number" || !Number.isFinite(r.accuracyMeters) || r.accuracyMeters < 0 || r.accuracyMeters > 10_000_000) return null;
    location.accuracyMeters = r.accuracyMeters;
  }
  if (r.label !== undefined && r.label !== null) {
    if (typeof r.label !== "string" || r.label.length > LOCATION_MAX_LABEL_LENGTH) return null;
    if (r.label.trim() !== "") location.label = r.label;
  }
  return location;
}

/** A contact card as it may be sent, or null. */
export function validContact(raw: unknown): SharedContact | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.userId !== "string" || r.userId.length === 0 || r.userId.length > 80) return null;
  if (typeof r.name !== "string" || r.name.trim() === "" || r.name.length > CONTACT_MAX_NAME_LENGTH) return null;
  return { userId: r.userId, name: r.name };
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
  /** Own messages: the server's time for the send that carried it (AC-9), which is what a device asking for it again can name. */
  serverAt?: string;
  /** A message that would not open: when this member asked its sender to send it again (AC-9). */
  resendRequestedAt?: string;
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
  if (r.location !== undefined && r.location !== null) {
    const location = validLocation(r.location);
    if (!location) fail("bad location");
    extras.location = location as SharedLocation;
  }
  if (r.resentFor !== undefined && r.resentFor !== null) {
    if (typeof r.resentFor !== "string" || r.resentFor.length > 40 || Number.isNaN(Date.parse(r.resentFor))) fail("bad resentFor");
    extras.resentFor = r.resentFor as string;
  }
  if (r.contact !== undefined && r.contact !== null) {
    const contact = validContact(r.contact);
    if (!contact) fail("bad contact");
    extras.contact = contact as SharedContact;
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
    ...(from.location ? { location: { ...from.location } } : {}),
    ...(from.contact ? { contact: { ...from.contact } } : {}),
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

/**
 * "I could not open what you sent; send it again" (AC-9). The message is
 * named by the one thing the asking device knows about it: the server's
 * time for its envelope.
 */
export interface ResendRequestPayload extends Base {
  kind: "resend-request";
  /** The member whose message would not open: only their devices answer. */
  to: string;
  /** The server's time for the envelope that would not open. ISO 8601. */
  at: string;
}

/**
 * What every device but the asking one gets when a message is sent again
 * (AC-9): the send has to name every device, and only one of them is owed
 * the message. It says nothing and changes nothing.
 */
export interface ResendSkipPayload extends Base {
  kind: "resend-skip";
}

export type ActionPayload = EditPayload | DeletePayload | StarPayload | PollVotePayload | ResendRequestPayload | ResendSkipPayload;

const ACTION_KINDS: ReadonlySet<string> = new Set<ActionPayload["kind"]>(["edit", "delete", "star", "poll-vote", "resend-request", "resend-skip"]);

export function isActionKind(kind: string): kind is ActionPayload["kind"] {
  return ACTION_KINDS.has(kind);
}

/** Kinds that go to the sender's own other devices only (the request is marked `ownDevicesOnly`). */
export function isOwnDevicesKind(kind: string): boolean {
  // "own-sync": up-groups GR-6 (groups/own-sync.ts).
  return kind === "star" || kind === "own-sync";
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
  if (r.kind === "resend-skip") return { ...base, kind: "resend-skip" };
  if (r.kind === "resend-request") {
    if (typeof r.to !== "string" || r.to.length === 0 || r.to.length > 80) fail("bad resend target");
    if (typeof r.at !== "string" || r.at.length > 40 || Number.isNaN(Date.parse(r.at))) fail("bad resend time");
    return { ...base, kind: "resend-request", to: r.to as string, at: r.at as string };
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
