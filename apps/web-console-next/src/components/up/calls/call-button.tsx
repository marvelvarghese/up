"use client";

import * as React from "react";
import { Phone, Video } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { CallError } from "@/lib/up/calls/call-manager";
import { CALL_STRINGS as S } from "@/lib/up/calls/strings";
import type { ConversationRecord } from "@/lib/up/message-store";
import { useWorkspace } from "../workspace-context";
import { useIsBlocked } from "../safety/blocking";
import { useCall } from "./call-provider";

/**
 * The call buttons in a direct chat's header (up-calls CL-2, CL-3): video,
 * then voice. They are there only where a call can be made: this page can make calls, and the chat is
 * with one other person.
 */
export function CallButton({ conversation, name }: { conversation: ConversationRecord | null; name: string }) {
  const { user } = useWorkspace();
  const { calls, call } = useCall();
  const { toast } = useToast();
  // Someone the member has blocked is not offered a call (up-safety SF-1); unblocking brings the buttons back.
  const peerBlocked = useIsBlocked(conversation?.kind === "direct" ? (conversation.peerUserId ?? null) : null);
  if (peerBlocked) return null;
  if (!calls || !conversation || conversation.kind !== "direct" || conversation.left) return null;
  if (!conversation.peerUserId || conversation.peerUserId === user.id) return null;
  const busy = call !== null && call.phase !== "ended";
  const start = (media: "audio" | "video") => () => {
    calls.start(conversation.id, media).catch((error: unknown) => {
      const code = error instanceof CallError ? error.code : "unavailable";
      toast({ kind: "error", title: code === "busy" ? S.alreadyInCall : code === "blocked" ? S.blocked : S.cannotCall });
    });
  };
  const look =
    "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 wide:h-9 wide:w-9";
  return (
    <>
      <button type="button" aria-label={S.startVideoWith(name)} title={S.startVideo} data-testid="call-video" disabled={busy} onClick={start("video")} className={look}>
        <Video className="h-5 w-5" aria-hidden />
      </button>
      <button type="button" aria-label={S.startVoiceWith(name)} title={S.startVoice} data-testid="call-voice" disabled={busy} onClick={start("audio")} className={look}>
        <Phone className="h-5 w-5" aria-hidden />
      </button>
    </>
  );
}
