/**
 * A chat's media, links and files (up-media MD-6), read from the message
 * history on this device. No server is asked: the list is what the stored
 * messages say. Framework-free; the store is whatever can page a chat.
 */

import { isVideo, type AttachmentRef } from "../attachments";
import { messageSortKey, type StoredMessage } from "../message-store";
import { linkify, type LinkPreview } from "./links";

export interface MediaItem {
  messageId: string;
  senderUserId: string;
  mine: boolean;
  at: string;
  attachment: AttachmentRef;
}

export interface LinkItem {
  messageId: string;
  senderUserId: string;
  mine: boolean;
  at: string;
  href: string;
  /** The preview the message carried for this address, if it did. */
  preview?: LinkPreview;
}

export interface ChatMedia {
  /** Photos and videos, newest first. */
  media: MediaItem[];
  /** Files and voice notes, newest first. */
  files: MediaItem[];
  /** Web addresses in messages, newest first. */
  links: LinkItem[];
  /** Every attachment id seen, for matching against what is kept on the device. */
  attachmentIds: string[];
}

export interface PagedMessages {
  page(conversationId: string, before: string | null, limit: number): Promise<StoredMessage[]>;
}

/** What one message contributes. */
export function mediaOf(message: StoredMessage): { media?: MediaItem; file?: MediaItem; links: LinkItem[] } {
  if (message.kind !== "text") return { links: [] };
  const base = { messageId: message.id, senderUserId: message.senderUserId, mine: message.mine, at: message.sentAt };
  const links: LinkItem[] = [];
  const seen = new Set<string>();
  for (const segment of linkify(message.body ?? "")) {
    if (segment.type !== "link" || segment.kind !== "web" || seen.has(segment.href)) continue;
    seen.add(segment.href);
    links.push({ ...base, href: segment.href, ...(message.preview?.url === segment.href ? { preview: message.preview } : {}) });
  }
  const attachment = message.attachment;
  if (!attachment) return { links };
  const item: MediaItem = { ...base, attachment };
  return attachment.kind === "image" || isVideo(attachment) ? { media: item, links } : { file: item, links };
}

const PAGE = 200;

/**
 * Read a chat's whole history, a page at a time from the newest, and sort
 * what it holds into media, files and links. `onProgress` is told after each
 * page; return false from it to stop early.
 */
export async function scanChatMedia(
  store: PagedMessages,
  conversationId: string,
  onProgress?: (soFar: ChatMedia) => boolean | void,
): Promise<ChatMedia> {
  const out: ChatMedia = { media: [], files: [], links: [], attachmentIds: [] };
  let before: string | null = null;
  for (;;) {
    const page = await store.page(conversationId, before, PAGE);
    // A page is oldest first; the lists are newest first.
    for (const message of [...page].reverse()) {
      const found = mediaOf(message);
      if (found.media) out.media.push(found.media);
      if (found.file) out.files.push(found.file);
      out.links.push(...found.links);
      if (message.attachment) out.attachmentIds.push(message.attachment.id);
    }
    if (page.length < PAGE) return out;
    before = messageSortKey(page[0]!);
    if (onProgress?.(out) === false) return out;
  }
}

export interface ChatUsage {
  conversationId: string;
  /** Attachments of this chat kept on the device. */
  count: number;
  bytes: number;
  ids: string[];
}

/**
 * What each chat's kept media adds up to, given what is kept (id -> bytes)
 * and each chat's attachment ids. An attachment forwarded into two chats is
 * counted in the first; `other` is what belongs to no chat any more (its
 * message was deleted), which "clear" removes too.
 */
export function usageByChat(kept: ReadonlyMap<string, number>, chats: readonly { conversationId: string; attachmentIds: readonly string[] }[]): { chats: ChatUsage[]; other: ChatUsage } {
  const claimed = new Set<string>();
  const usage: ChatUsage[] = [];
  for (const chat of chats) {
    const ids: string[] = [];
    let bytes = 0;
    for (const id of chat.attachmentIds) {
      const size = kept.get(id);
      if (size === undefined || claimed.has(id)) continue;
      claimed.add(id);
      ids.push(id);
      bytes += size;
    }
    if (ids.length > 0) usage.push({ conversationId: chat.conversationId, count: ids.length, bytes, ids });
  }
  const orphans = [...kept.keys()].filter((id) => !claimed.has(id));
  usage.sort((a, b) => b.bytes - a.bytes);
  return {
    chats: usage,
    other: { conversationId: "", count: orphans.length, bytes: orphans.reduce((sum, id) => sum + (kept.get(id) ?? 0), 0), ids: orphans },
  };
}
