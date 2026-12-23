/**
 * Albums in the thread (up-media MD-1): photos sent together are separate
 * messages on the wire (an older client shows them one by one) and ONE bubble
 * here. Pure functions over the thread's layout; nothing imports React.
 */

import type { StoredMessage } from "../message-store";
import type { ThreadItem } from "../thread-layout";

type MessageItem = Extract<ThreadItem, { type: "message" }>;

/** A thread item; a message item may stand for a whole album. */
export type AlbumThreadItem =
  | Exclude<ThreadItem, { type: "message" }>
  | (MessageItem & {
      /**
       * Every photo of the album that is next to this one in the thread, this
       * message first. Absent for a message that is not (or is alone of) an album.
       */
      album?: StoredMessage[];
    });

function albumOf(message: StoredMessage): string | null {
  if (message.kind !== "text" || message.attachment?.kind !== "image") return null;
  return message.attachment.album?.id ?? null;
}

/**
 * Fold neighbouring photos of one album, from one sender, into the first of
 * them. What comes between two photos (another message, a date chip) splits
 * the album in two; a photo on its own stays an ordinary bubble. The folded
 * item keeps the first photo's place in its run and takes the last one's end
 * of it, so tails and group avatars fall where they did.
 */
export function collapseAlbums(items: readonly ThreadItem[]): AlbumThreadItem[] {
  const out: AlbumThreadItem[] = [];
  for (const item of items) {
    const previous = out[out.length - 1];
    if (item.type === "message" && previous?.type === "message") {
      const id = albumOf(item.message);
      if (id !== null && albumOf(previous.message) === id && previous.message.senderUserId === item.message.senderUserId) {
        const album = [...(previous.album ?? [previous.message]), item.message];
        out[out.length - 1] = { ...previous, album, lastOfRun: item.lastOfRun };
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

/** The captions of an album's photos, in order: the text under the grid. A photo's label is not a caption. */
export function albumCaptions(album: readonly StoredMessage[], labelOf: (message: StoredMessage) => string): string[] {
  return album.map((message) => message.body ?? "").filter((body, i) => body !== "" && body !== labelOf(album[i]!));
}

/** How many tiles the grid shows; the last one says how many more there are. */
export const ALBUM_TILES = 4;

export interface AlbumGrid {
  columns: number;
  /** Tiles shown. */
  shown: number;
  /** Photos behind the last tile's "+N". */
  more: number;
  /** The first tile spans the full width (three photos: one above two). */
  wideFirst: boolean;
}

export function albumGrid(count: number): AlbumGrid {
  const shown = Math.min(count, ALBUM_TILES);
  return { columns: count === 1 ? 1 : 2, shown, more: count - shown, wideFirst: count === 3 };
}

/** An album's status for the sender: the least far along of its photos. */
export function albumStatus(album: readonly StoredMessage[]): StoredMessage["status"] {
  const order = ["failed", "blocked", "pending", "sent", "delivered", "read"] as const;
  let worst: StoredMessage["status"];
  for (const message of album) {
    if (!message.status) continue;
    if (worst === undefined || order.indexOf(message.status) < order.indexOf(worst)) worst = message.status;
  }
  return worst;
}
