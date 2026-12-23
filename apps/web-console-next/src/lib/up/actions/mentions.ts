/**
 * Mentions (up-actions AC-6).
 *
 * In a group, "@Name" in a message mentions that member. On the wire and in
 * the store a text then carries
 *
 *   mentions:      the mentioned members' ids, each once, in order of first mention;
 *   mentionSpans:  where in the body each "@Name" is: [index into mentions, start, length].
 *
 * The body keeps "@Name" as it was typed, so a client that does not know
 * mentions shows readable text. A client that does draws each span with the
 * member's name as it is now.
 *
 * "This message mentions me" is `mentions.includes(selfId)`. On the send
 * request, the envelopes for a mentioned member's devices carry
 * `mention: true` (up-flow FL-2), so the server wakes them through a mute.
 */
import type { ConversationRecord } from "../message-store";
import type { TextExtras } from "./wire";

/** A member who can be mentioned, with the name to type and to match. */
export interface Mentionable {
  userId: string;
  name: string;
}

export const MAX_MENTIONS = 50;
export const MAX_MENTION_SPANS = 100;

const boundary = (char: string | undefined): boolean => char === undefined || !/[\p{L}\p{N}_]/u.test(char);

/**
 * Find the "@Name" of each member in a text. Longer names are tried first,
 * so "@Ben Okafor" is not read as "@Ben"; a name must end at a word boundary.
 */
export function findMentions(text: string, members: readonly Mentionable[]): Pick<TextExtras, "mentions" | "mentionSpans"> {
  const byLength = members.filter((member) => member.name.trim() !== "").sort((a, b) => b.name.length - a.name.length);
  const found: { userId: string; start: number; length: number }[] = [];
  for (let at = text.indexOf("@"); at !== -1 && found.length < MAX_MENTION_SPANS; at = text.indexOf("@", at + 1)) {
    if (!boundary(text[at - 1])) continue;
    const rest = text.slice(at + 1).toLowerCase();
    const member = byLength.find((candidate) => rest.startsWith(candidate.name.toLowerCase()) && boundary(text[at + 1 + candidate.name.length]));
    if (!member) continue;
    found.push({ userId: member.userId, start: at, length: member.name.length + 1 });
    at += member.name.length;
  }
  const mentions: string[] = [];
  const mentionSpans: [number, number, number][] = [];
  for (const item of found) {
    let index = mentions.indexOf(item.userId);
    if (index === -1) {
      if (mentions.length >= MAX_MENTIONS) continue;
      index = mentions.push(item.userId) - 1;
    }
    mentionSpans.push([index, item.start, item.length]);
  }
  return mentions.length > 0 ? { mentions, mentionSpans } : {};
}

/** Whether a message mentions this member. */
export function mentionsUser(message: Pick<TextExtras, "mentions">, userId: string): boolean {
  return message.mentions?.includes(userId) ?? false;
}

/** The chat row's @ mark: set when a message that mentions this member arrives unseen, cleared when the chat is read. */
export function noteMention(
  conversation: ConversationRecord,
  message: Pick<TextExtras, "mentions">,
  context: { selfId: string; fromSelf: boolean; viewing: boolean },
): ConversationRecord {
  if (context.fromSelf || context.viewing || conversation.mentioned || !mentionsUser(message, context.selfId)) return conversation;
  return { ...conversation, mentioned: true };
}

/**
 * Mark the envelopes that go to a mentioned member's devices (`mention: true`,
 * up-flow FL-2): the server sends their wake-up even if that member has the
 * chat muted. It learns which devices a message mentions, and nothing of
 * what the message says.
 */
export function markMentions<E extends { deviceId: string }>(
  envelopes: E[],
  devices: readonly { deviceId: string; userId: string }[],
  payload: { kind: string } & Pick<TextExtras, "mentions">,
): (E & { mention?: boolean })[] {
  if (payload.kind !== "text" || !payload.mentions?.length) return envelopes;
  const mentioned = new Set(payload.mentions);
  const owner = new Map(devices.map((device) => [device.deviceId, device.userId]));
  return envelopes.map((envelope) => (mentioned.has(owner.get(envelope.deviceId) ?? "") ? { ...envelope, mention: true } : envelope));
}

export type BodyPart = { text: string } | { text: string; userId: string };

/**
 * A body cut into plain runs and mentions, each mention worded with the
 * member's name as it is now ("@" + `nameOf`). Spans that do not fit the
 * body (it was edited by an older client, say) are left as plain text.
 */
export function bodyParts(body: string, message: Pick<TextExtras, "mentions" | "mentionSpans">, nameOf: (userId: string) => string | null): BodyPart[] {
  const spans = [...(message.mentionSpans ?? [])].sort((a, b) => a[1] - b[1]);
  const parts: BodyPart[] = [];
  let at = 0;
  for (const [index, start, length] of spans) {
    const userId = message.mentions?.[index];
    if (!userId || start < at || start + length > body.length || body[start] !== "@") continue;
    if (start > at) parts.push({ text: body.slice(at, start) });
    const name = nameOf(userId);
    parts.push({ text: name ? `@${name}` : body.slice(start, start + length), userId });
    at = start + length;
  }
  if (at < body.length) parts.push({ text: body.slice(at) });
  return parts;
}
