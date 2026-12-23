import * as React from "react";
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from "lucide-react";
import type { CallNotice } from "@/lib/up/calls/notice";
import { callNoticeText } from "@/lib/up/calls/strings";
import type { LastMessage } from "@/lib/up/message-store";

/** The icon for a call's notice: missed stands out, the rest say which way the call went. */
export function CallNoticeIcon({ notice, className }: { notice: CallNotice; className?: string }) {
  const Icon =
    notice.direction === "incoming" && notice.outcome !== "completed" && notice.outcome !== "declined"
      ? PhoneMissed
      : notice.media === "video"
        ? Video
        : notice.outcome !== "completed"
          ? Phone
          : notice.direction === "incoming"
            ? PhoneIncoming
            : PhoneOutgoing;
  return <Icon className={className} aria-hidden />;
}

/** The words of a call's notice in a thread, drawn from its data. */
export function callNoticeLabel(notice: CallNotice): string {
  return callNoticeText(notice);
}

/** The chat list's preview of a conversation whose last item is a call. */
export function callPreview(last: LastMessage): string | null {
  return last.call ? callNoticeText(last.call) : null;
}
