"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { alertDue, arrivedElsewhere, playChime, readAlertPref, unreadSnapshot, vibrate, type Seen } from "@/lib/up/flow/alerts";
import { badgeCount, plainTitle, showBadge, titleWithCount } from "@/lib/up/flow/badge";
import { useConversations } from "../messenger-provider";
import { useWorkspace } from "../workspace-context";

/**
 * What the member notices without looking at the app (up-flow FL-7): the
 * unread count on the app's icon and in the tab's title, and a sound and a
 * vibration when a message arrives somewhere other than the open chat.
 * Draws nothing.
 */
export function OutsideSignals(): null {
  const conversations = useConversations();
  const { user } = useWorkspace();
  const pathname = usePathname();
  const count = conversations ? badgeCount(conversations) : null;

  // The icon's badge: set when the chats are known, and again whenever the count changes.
  React.useEffect(() => {
    if (count !== null) void showBadge(count);
  }, [count]);

  // The tab's title. The address is a dependency because a change of page may write the plain title back.
  React.useEffect(() => {
    if (count === null) return;
    const wanted = titleWithCount(plainTitle(document.title), count);
    if (document.title !== wanted) document.title = wanted;
  }, [count, pathname]);

  // Leaving (signing out, another workspace): the plain title, and no number left on the icon.
  React.useEffect(
    () => () => {
      document.title = plainTitle(document.title);
      void showBadge(0);
    },
    [],
  );

  const before = React.useRef<Map<string, Seen> | null>(null);
  const lastAlertAt = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!conversations) return;
    const now = Date.now();
    const arrived = arrivedElsewhere(before.current, conversations, now);
    before.current = unreadSnapshot(conversations);
    // In front only: behind, the system's notification is the signal.
    if (!arrived || document.visibilityState !== "visible" || !alertDue(lastAlertAt.current, now)) return;
    lastAlertAt.current = now;
    if (readAlertPref("sound", user.id)) void playChime();
    if (readAlertPref("vibration", user.id)) vibrate();
  }, [conversations, user.id]);

  return null;
}
