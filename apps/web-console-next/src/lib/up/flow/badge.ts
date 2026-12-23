/**
 * The unread count outside the app (up-flow FL-7): on the installed app's
 * icon and in the browser tab's title.
 *
 * The count is the number of unread chats, as the Chats tab shows it, with
 * muted chats left out: a muted chat is one the member asked not to be told
 * about, unless someone mentioned them in it. Nothing about any chat leaves the device for this: the operating
 * system is given a number.
 */
import type { ConversationRecord } from "../message-store";
import { upPlatform } from "../platform";
import { chatMuted } from "./chat-actions";
import { isChatUnread } from "./chat-sync";

type Counted = Pick<ConversationRecord, "unread" | "markedUnread" | "mutedUntil" | "last" | "mentioned">;

/** Unread chats that are not muted, and muted ones in which the member was mentioned (up-actions AC-6). */
export function badgeCount(conversations: readonly Counted[], now: number = Date.now()): number {
  let count = 0;
  for (const conversation of conversations) {
    if (!conversation.last || !isChatUnread(conversation)) continue;
    if (chatMuted(conversation, now) && !conversation.mentioned) continue;
    count += 1;
  }
  return count;
}

/** The count as the title shows it: "99+" past two digits. */
export function countLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** The tab's title: "(3) Up" with unread chats, the plain title with none. */
export function titleWithCount(title: string, count: number): string {
  return count > 0 ? `(${countLabel(count)}) ${title}` : title;
}

/** A title this module wrote, back to the plain one. */
export function plainTitle(title: string): string {
  return title.replace(/^\(\d+\+?\) /, "");
}

interface BadgeNavigator {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/**
 * Put the count on the app's icon, or take it off at zero. The installed web
 * app through the Badging API; the native apps through the badge plugin, and
 * only where the member already allows it (this never asks). Does nothing
 * where neither exists. Never throws.
 */
export async function showBadge(count: number, nav: BadgeNavigator | undefined = globalThis.navigator as BadgeNavigator | undefined): Promise<void> {
  try {
    if (upPlatform() !== "web") {
      const { Badge } = await import("@capawesome/capacitor-badge");
      if (!(await Badge.isSupported()).isSupported) return;
      if ((await Badge.checkPermissions()).display !== "granted") return;
      if (count > 0) await Badge.set({ count });
      else await Badge.clear();
      return;
    }
    if (count > 0) await nav?.setAppBadge?.(count);
    else await nav?.clearAppBadge?.();
  } catch {
    /* no badge on this device */
  }
}
