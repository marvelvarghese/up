/**
 * Ask for a message again (up-actions AC-9).
 *
 * A message that would not open is kept as a placeholder ("Couldn't decrypt
 * this message"). The member can ask its sender to send it again:
 *
 *   1. The asking device sends `resend-request` in the chat, naming the
 *      sender and the one thing it knows about the message: the server's
 *      time for the envelope (`at`).
 *   2. Each of the sender's devices that still has a message it sent in
 *      that chat at that server time, to that member, starts a fresh session
 *      with the asking device (a new prekey bundle; in a group, its sender
 *      key is given to that device again with the next message) and sends
 *      the message again, marked `resentFor: at`.
 *   3. The asking device puts the message where the placeholder was.
 *
 * WHO GETS IT. A send has to name every device in the chat, but only the
 * asking device is owed the message: it alone gets it, encrypted pairwise
 * in the fresh session (in a group too, not under the sender key), and
 * every other device gets a `resend-skip` that says nothing. So someone who
 * joined a group later is never handed an older message this way, and they
 * cannot ask for one either: in a group a device answers only for a message
 * whose recipients, recorded when it was sent, include the asking member.
 * A message deleted since is not sent again. In a group that has since been
 * closed to everyone but admins (up-groups GR-2), a member who is not one
 * does not answer: their message, sent again, would be dropped like any
 * post of theirs.
 *
 * Both sides are rate-limited per chat, and everything travels as encrypted
 * payloads: the server sees one more send each way and nothing of what was
 * asked for.
 */
import type { DeviceListEntry, OutgoingEnvelope, ReceivedEnvelope } from "@saas/contracts/messaging";
import type { OutboxRecord, StoredMessage } from "../message-store";
import { mayPost } from "../groups/settings";
import type { TextPayload, WirePayload } from "../wire";
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { unchanged } from "./host";
import { pickTextExtras, type ResendRequestPayload, type ResendSkipPayload, type TextExtras } from "./wire";

/** How many requests one device makes in one chat within the window. */
export const RESEND_REQUESTS_PER_CHAT = 5;
/** How many requests from one member a device answers in one chat within the window. */
export const RESEND_ANSWERS_PER_CHAT = 5;
export const RESEND_WINDOW_MS = 60 * 60 * 1000;
/** How many messages one request may bring back. */
const MAX_RESENT_PER_REQUEST = 3;
/** A message with no recorded server time is matched by its own time, this close. */
const LOOSE_MATCH_MS = 60_000;

/** Request and answer times per account and chat, on this page only. */
const asked = new Map<string, number[]>();
const answered = new Map<string, number[]>();

function allow(times: Map<string, number[]>, key: string, limit: number, now: number): boolean {
  const recent = (times.get(key) ?? []).filter((at) => now - at < RESEND_WINDOW_MS);
  if (recent.length >= limit) {
    times.set(key, recent);
    return false;
  }
  times.set(key, [...recent, now]);
  return true;
}

/** Forget the counts (the tests start each case clean; "asked" alone lets a test reach the answering side's limit). */
export function resetResendLimits(which: "all" | "asked" = "all"): void {
  asked.clear();
  if (which === "all") answered.clear();
}

/** Whether the member can ask for this message again now (the placeholder shows the button then). */
export function canAskAgain(message: StoredMessage): boolean {
  return message.kind === "undecryptable" && !message.resendRequestedAt;
}

/**
 * Ask the sender of a message that would not open to send it again.
 * "asked": the request is on its way. "limited": too many in this chat
 * lately. Null: there is nothing to ask for.
 */
export async function askToSendAgain(host: ActionHost, conversationId: string, messageId: string): Promise<"asked" | "limited" | null> {
  const outcome = await host.serial(async () => {
    const conversation = host.store.conversation(conversationId);
    const message = await host.store.message(messageId);
    if (!conversation || conversation.left || !message || message.conversationId !== conversationId || !canAskAgain(message)) return null;
    const nowMs = host.now();
    if (!allow(asked, `${host.userId}:${conversationId}`, RESEND_REQUESTS_PER_CHAT, nowMs)) return "limited" as const;
    const now = new Date(nowMs).toISOString();
    const id = host.newId();
    const payload: ResendRequestPayload = { v: 1, kind: "resend-request", id, conversationId, sentAt: now, to: message.senderUserId, at: message.sortAt };
    const next: StoredMessage = { ...message, resendRequestedAt: now };
    await host.store.commit({ messages: [next], outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }] });
    return next;
  });
  if (outcome === null || outcome === "limited") return outcome;
  host.emit({ type: "messages", conversationId, messages: [outcome] });
  host.pump();
  return "asked";
}

/** After a text was sent: keep the server's time for it, which is how a device that could not open it will name it. */
export async function recordServerTime(host: ActionHost, messageId: string, serverAt: string): Promise<void> {
  await host.serial(async () => {
    const message = await host.store.message(messageId);
    if (!message || !message.mine || message.kind !== "text" || message.serverAt === serverAt) return;
    await host.store.commit({ messages: [{ ...message, serverAt }] });
  });
}

/** This member's messages in a chat that the server took at `at`. */
async function sentAt(host: ActionHost, conversationId: string, at: string): Promise<StoredMessage[]> {
  const atMs = Date.parse(at);
  const out: StoredMessage[] = [];
  let before: string | null = null;
  for (;;) {
    const page = await host.store.page(conversationId, before, 200);
    for (const message of page) {
      if (!message.mine || message.kind !== "text" || message.deletedBy || !message.body) continue;
      if (message.status === "pending" || message.status === "failed" || message.status === "blocked") continue;
      // Exactly: the time this device recorded for its send, or (a copy from another of this member's devices) the time it arrived.
      const exact = message.serverAt === at || (message.serverAt === undefined && message.sortAt === at);
      // A message sent before server times were kept: by its own clock, closely.
      const loose = message.serverAt === undefined && Math.abs(Date.parse(message.sentAt) - atMs) <= LOOSE_MATCH_MS;
      if (exact || loose) out.push(message);
    }
    const first = page[0];
    if (page.length < 200 || !first) break;
    // Older pages cannot hold it once they are a good way before the time asked about.
    if (Date.parse(first.sortAt) < atMs - 24 * 60 * 60 * 1000) break;
    before = `${first.sortAt}|${first.id}`;
  }
  return out.slice(-MAX_RESENT_PER_REQUEST);
}

/** A `resend-request` arrived. */
export async function receiveResendRequest(host: ActionHost, payload: ResendRequestPayload, received: ReceivedAction): Promise<ActionOutcome> {
  const { envelope, conversation } = received;
  if (payload.to !== host.userId || conversation.left) return unchanged(received);
  // Where only admins send (up-groups GR-2), a message from anyone else is dropped by every device, sent again or
  // not: nothing this device could send would be shown, so it sends nothing.
  if (!mayPost(conversation, host.userId)) return unchanged(received);
  // One's own device asking is this device's own message: answered like anyone's, to that device.
  const asker = envelope.senderUserId;
  const found = (await sentAt(host, conversation.id, payload.at)).filter(
    // In a group, only what was sent to the asking member: the recipients were recorded with the message.
    (message) => conversation.kind !== "group" || asker === host.userId || (message.format === 2 && message.receipts?.[asker] !== undefined),
  );
  if (found.length === 0) return unchanged(received);
  if (!allow(answered, `${host.userId}:${conversation.id}:${envelope.senderUserId}`, RESEND_ANSWERS_PER_CHAT, host.now())) return unchanged(received);

  // In a group, the device that could not read it is given the sender key again with the next message.
  // (Its fresh pairwise session is started when the send is prepared: `resendEnvelopes`.)
  let next = conversation;
  if (conversation.kind === "group" && conversation.senderKeyDistributedTo?.includes(envelope.senderDeviceId)) {
    next = { ...conversation, senderKeyDistributedTo: conversation.senderKeyDistributedTo.filter((deviceId) => deviceId !== envelope.senderDeviceId) };
  }

  const nowMs = host.now();
  const now = new Date(nowMs).toISOString();
  const outbox: OutboxRecord[] = found.map((message) => {
    const remaining = message.expiresAt ? Math.floor((Date.parse(message.expiresAt) - nowMs) / 1000) : undefined;
    const extras: TextExtras = { ...pickTextExtras(message), resentFor: payload.at, resentTo: envelope.senderDeviceId };
    const text: TextPayload = {
      v: 1,
      kind: "text",
      id: message.id,
      conversationId: conversation.id,
      sentAt: message.sentAt,
      body: message.body ?? "",
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.attachment ? { attachment: message.attachment } : {}),
      ...(remaining !== undefined && remaining > 0 ? { expiresInSeconds: remaining } : {}),
      ...extras,
    };
    // Its own outbox id: what becomes of this send must not touch the message's ticks.
    return { id: host.newId(), conversationId: conversation.id, createdAt: now, payload: text, attempt: null, tries: 0 };
  });
  return { conversation: next, messages: [], outbox };
}

/**
 * The placeholder a message sent again belongs to: on this device, in this
 * chat, from this sender, for the envelope the server took at `resentFor`.
 */
export async function placeholderFor(host: ActionHost, payload: Pick<TextPayload, "conversationId" | "resentFor">, envelope: ReceivedEnvelope): Promise<StoredMessage | null> {
  if (!payload.resentFor) return null;
  const floor = `${payload.resentFor}|`;
  let before: string | null = null;
  for (;;) {
    const page = await host.store.page(payload.conversationId, before, 200);
    for (const message of page) {
      if (message.kind === "undecryptable" && message.senderUserId === envelope.senderUserId && message.sortAt === payload.resentFor) return message;
    }
    const first = page[0];
    if (page.length < 200 || !first) return null;
    before = `${first.sortAt}|${first.id}`;
    if (before < floor) return null;
  }
}

/**
 * The envelopes of a send that carries a message again: the message for the
 * asking device, `resend-skip` for every other. `seal` encrypts one payload
 * pairwise for one device (null: no session with it).
 */
export async function resendEnvelopes(
  host: ActionHost,
  payload: TextPayload,
  targets: readonly DeviceListEntry[],
  seal: (device: DeviceListEntry, payload: WirePayload) => Promise<OutgoingEnvelope | null>,
): Promise<OutgoingEnvelope[]> {
  const { resentTo, ...message } = payload;
  // Deleted since it was asked for: nobody gets it.
  const stored = await host.store.message(payload.id);
  const still = stored !== undefined && stored !== null && stored.kind === "text" && !stored.deletedBy;
  // A fresh session with the device that could not read it, from a new prekey bundle.
  const asker = targets.find((device) => device.deviceId === resentTo);
  if (still && asker) await host.renewSession(asker.userId, asker.deviceId);
  const skip: ResendSkipPayload = { v: 1, kind: "resend-skip", id: host.newId(), conversationId: payload.conversationId, sentAt: new Date(host.now()).toISOString() };
  const envelopes: OutgoingEnvelope[] = [];
  for (const device of targets) {
    const envelope = await seal(device, still && device.deviceId === resentTo ? message : skip);
    if (envelope) envelopes.push(envelope);
  }
  return envelopes;
}
