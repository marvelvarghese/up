"use client";

import type { StoredMessage } from "@/lib/up/message-store";
import { groupNoticeLines } from "@/lib/up/groups/notices";
import { useWorkspace } from "../workspace-context";

/** A group notice's sentences, worded from the stored event (up-groups GR-1). */
export function GroupNoticeText({ message, nameOf }: { message: StoredMessage; nameOf: (userId: string) => string }) {
  const { user } = useWorkspace();
  const lines = groupNoticeLines(message, { selfId: user.id, nameOf });
  if (lines.length === 1) return <>{lines[0]}</>;
  return (
    <span className="flex flex-col">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}
