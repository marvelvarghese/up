/**
 * Polls (up-actions AC-7).
 *
 * A poll is a text message with a `poll` (question, 2 to 12 options, one
 * answer or several); its body says the same in plain text, so a client
 * that does not know polls shows something readable. A vote is its own
 * encrypted message, `poll-vote`, carrying the voter's WHOLE current choice.
 *
 * Each device tallies what it has received: on the poll's stored message it
 * keeps, per voter, their latest choice (`pollVotes`). A vote replaces that
 * voter's line only when it is newer by the voter's own clock, so a vote
 * that arrives twice, or late after a newer one, changes nothing, and
 * nobody is counted twice. There is no server tally and no closing.
 */
import { t } from "../../i18n";
import type { StoredMessage } from "../message-store";
import type { Messenger } from "../messenger";
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { unchanged } from "./host";
import { validPoll, type Poll, type PollVotePayload } from "./wire";

/** The plain-text form of a poll: what an older client shows, and the chat list's preview. */
export function pollBody(poll: Poll): string {
  return [`📊 ${poll.question}`, ...poll.options.map((option) => `• ${option}`)].join("\n");
}

/** Trim a drafted poll and say whether it can be sent. */
export function draftPoll(question: string, options: readonly string[], multiple: boolean): Poll | null {
  return validPoll({ question: question.trim(), options: options.map((option) => option.trim()).filter((option) => option !== ""), multiple });
}

/** Ask a chat a question. Resolves once the poll is stored and queued. */
export async function sendPoll(messenger: Pick<Messenger, "sendText">, conversationId: string, poll: Poll): Promise<StoredMessage> {
  const valid = validPoll(poll);
  if (!valid) throw new Error(t("poll.aPollNeedsAQuestionAnd"));
  return messenger.sendText(conversationId, pollBody(valid), { extras: { poll: valid } });
}

/** Whether a choice fits a poll: real options, each once, and one at most unless several are allowed. */
function fits(poll: Poll, options: readonly number[]): boolean {
  if (new Set(options).size !== options.length) return false;
  if (!options.every((option) => Number.isInteger(option) && option >= 0 && option < poll.options.length)) return false;
  return poll.multiple || options.length <= 1;
}

function withVote(message: StoredMessage, voter: string, options: readonly number[], at: string): StoredMessage | null {
  const before = message.pollVotes?.[voter];
  // Newer by the voter's own clock, or it changes nothing.
  if (before && Date.parse(at) <= Date.parse(before.at)) return null;
  return { ...message, pollVotes: { ...(message.pollVotes ?? {}), [voter]: { options: [...options].sort((a, b) => a - b), at } } };
}

/**
 * Vote, change a vote, or withdraw it (an empty choice). The tally here
 * changes at once; the vote goes to everyone in the chat.
 */
export async function votePoll(host: ActionHost, conversationId: string, pollId: string, options: readonly number[]): Promise<StoredMessage | null> {
  const changed = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    const message = await host.store.message(pollId);
    if (!conversation || conversation.left || !message || message.conversationId !== conversationId || !message.poll || message.deletedBy) return null;
    if (!fits(message.poll, options)) return null;
    const mine = message.pollVotes?.[host.userId]?.options ?? [];
    const wanted = [...options].sort((a, b) => a - b);
    if (mine.length === wanted.length && mine.every((option, index) => option === wanted[index])) return null;
    const now = new Date(host.now()).toISOString();
    const next = withVote(message, host.userId, wanted, now);
    if (!next) return null;
    const id = host.newId();
    const payload: PollVotePayload = { v: 1, kind: "poll-vote", id, conversationId, sentAt: now, pollId, options: wanted };
    await host.store.commit({ messages: [next], outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }] });
    return next;
  });
  if (!changed) return null;
  host.emit({ type: "messages", conversationId, messages: [changed] });
  host.pump();
  return changed;
}

/** A `poll-vote` payload arrived: from anyone in the chat, this member's other devices included. */
export async function receivePollVote(host: ActionHost, payload: PollVotePayload, received: ReceivedAction): Promise<ActionOutcome> {
  const target = await host.store.message(payload.pollId);
  if (!target || target.conversationId !== received.conversation.id || !target.poll || target.deletedBy) return unchanged(received);
  if (!fits(target.poll, payload.options)) return unchanged(received);
  const next = withVote(target, received.envelope.senderUserId, payload.options, payload.sentAt);
  return next ? { conversation: received.conversation, messages: [next] } : unchanged(received);
}

export interface PollTally {
  /** Votes per option, in the poll's order. */
  counts: number[];
  /** How many people have a vote in (a withdrawn one does not count). */
  voters: number;
  /** This member's own choice. */
  mine: number[];
  /** Who chose each option, in the poll's order. */
  voterIds: string[][];
}

/** The result as this device knows it. Voters who left the group stay counted: they voted. */
export function pollTally(message: Pick<StoredMessage, "poll" | "pollVotes">, selfId: string): PollTally {
  const size = message.poll?.options.length ?? 0;
  const counts = Array.from({ length: size }, () => 0);
  const voterIds: string[][] = Array.from({ length: size }, () => []);
  let voters = 0;
  for (const [userId, vote] of Object.entries(message.pollVotes ?? {})) {
    const chosen = vote.options.filter((option) => option < size);
    if (chosen.length === 0) continue;
    voters++;
    for (const option of chosen) {
      counts[option]!++;
      voterIds[option]!.push(userId);
    }
  }
  return { counts, voters, mine: message.pollVotes?.[selfId]?.options ?? [], voterIds };
}
