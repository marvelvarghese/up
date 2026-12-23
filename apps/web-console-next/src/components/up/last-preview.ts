"use client";

import * as React from "react";
import { previewOf, type LastMessage } from "@/lib/up/message-store";
import { wordedLast } from "@/lib/up/last-words";
import { personName } from "@/lib/up/people";
import { usePeople, useWorkspace } from "./workspace-context";

/** Words a chat row's last message in the language and with the names of now (up-reach RC-1). */
export function useLastPreview(): (last: LastMessage) => string {
  const { org, user } = useWorkspace();
  const people = usePeople(org.id).data?.people;
  return React.useCallback(
    (last) => {
      const message = wordedLast(last);
      if (!message) return last.preview;
      const nameOf = (userId: string) => personName(people?.find((person) => person.userId === userId) ?? { userId, displayName: null, email: null });
      return previewOf(message, nameOf, user.id);
    },
    [people, user.id],
  );
}
