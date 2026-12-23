/**
 * Answering a Status (GR-4, design §6). A reply is an ordinary encrypted
 * message in the direct chat with the poster, carrying `statusReply`: which
 * item it answers and a short excerpt of it, drawn as a quote. A quick
 * reaction is the same with the emoji as the body and `reaction: true`.
 * A client older than GR-4 shows the body alone.
 *
 * The server learns nothing new: it is a direct message like any other.
 */
import { t } from "../../i18n";
import type { ConversationRecord, StatusRecord, StoredMessage } from "../message-store";
import type { StatusContent } from "../status";

/** The excerpt of the Status a reply quotes, in UTF-16 code units. */
export const MAX_STATUS_EXCERPT_LENGTH = 160;
/** The emoji offered under a Status. */
export const STATUS_REACTIONS = ["❤️", "😂", "😮", "😢", "🙏", "👍"] as const;

export interface StatusReply {
  /** `sts_<32 hex>`: the item answered. */
  statusId: string;
  /** What the item was, so the quote can say "Photo" for a picture without a caption. */
  kind: "text" | "image";
  /** The item's text or caption, cut short; empty for a picture without a caption. */
  excerpt: string;
  /** The body is a quick reaction (one emoji), not a written reply. */
  reaction?: true;
}

/** What GR-4 adds to a text message, on the wire and in the store. */
export interface StatusReplyExtra {
  statusReply?: StatusReply;
}

const STATUS_ID = /^sts_[0-9a-f]{32}$/;

/** Read `statusReply` from a `text` payload; `fail` throws for a malformed one. */
export function decodeStatusReply(r: Record<string, unknown>, fail: (message: string) => never): StatusReplyExtra {
  const raw = r.statusReply;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return fail("bad statusReply");
  const s = raw as Record<string, unknown>;
  if (typeof s.statusId !== "string" || !STATUS_ID.test(s.statusId)) return fail("bad statusReply id");
  if (s.kind !== "text" && s.kind !== "image") return fail("bad statusReply kind");
  if (typeof s.excerpt !== "string" || s.excerpt.length > MAX_STATUS_EXCERPT_LENGTH) return fail("bad statusReply excerpt");
  if (s.reaction !== undefined && s.reaction !== null && typeof s.reaction !== "boolean") return fail("bad statusReply reaction");
  return { statusReply: { statusId: s.statusId, kind: s.kind, excerpt: s.excerpt, ...(s.reaction ? { reaction: true as const } : {}) } };
}

/** The `statusReply` of a payload or a stored message, to copy onto the other. */
export function pickStatusReply(from: StatusReplyExtra): StatusReplyExtra {
  return from.statusReply ? { statusReply: from.statusReply } : {};
}

/** The quote a reply to this item carries. */
export function statusReplyFor(statusId: string, content: StatusContent, reaction = false): StatusReply {
  const text = content.type === "text" ? content.text : (content.caption ?? "");
  return {
    statusId,
    kind: content.type,
    excerpt: text.replace(/\s+/g, " ").trim().slice(0, MAX_STATUS_EXCERPT_LENGTH),
    ...(reaction ? { reaction: true as const } : {}),
  };
}

/** What a messenger needs to answer a Status with. */
export interface StatusReplyMessenger {
  openDirect(userId: string): Promise<ConversationRecord>;
  sendText(conversationId: string, text: string, options?: { extras?: StatusReplyExtra }): Promise<StoredMessage>;
}

/** Send a written reply, or a quick reaction, to the poster of a Status, in the direct chat with them. */
export async function answerStatus(
  messenger: StatusReplyMessenger,
  target: { authorUserId: string; statusId: string; content: StatusContent },
  answer: { text: string } | { reaction: string },
): Promise<StoredMessage> {
  const reaction = "reaction" in answer;
  const body = reaction ? answer.reaction : answer.text.trim();
  if (!body) throw new Error(t("statusReply.aReplyNeedsSomeText"));
  const conversation = await messenger.openDirect(target.authorUserId);
  return messenger.sendText(conversation.id, body, { extras: { statusReply: statusReplyFor(target.statusId, target.content, reaction) } });
}

/**
 * A reaction that reached the poster: the viewer's row in the item's viewer
 * list, with the emoji. Null when it is not a reaction to a live item of
 * this member's own, from someone else, in a direct chat.
 */
export function statusReactionChange(
  record: StatusRecord | null,
  reply: StatusReply | undefined,
  from: { senderUserId: string; fromSelf: boolean; direct: boolean; emoji: string; at: string; selfId: string },
): StatusRecord | null {
  if (!reply?.reaction || !record || from.fromSelf || !from.direct) return null;
  if (record.authorUserId !== from.selfId || from.senderUserId === from.selfId) return null;
  const emoji = Array.from(from.emoji).slice(0, 8).join("");
  const viewers = record.viewers.some((viewer) => viewer.userId === from.senderUserId)
    ? record.viewers.map((viewer) => (viewer.userId === from.senderUserId ? { ...viewer, reaction: emoji } : viewer))
    : [...record.viewers, { userId: from.senderUserId, at: from.at, reaction: emoji }];
  return { ...record, viewers };
}
