"use client";

import * as React from "react";
import { Settings2 } from "lucide-react";
import { groupSettings, setGroupSettings } from "@/lib/up/groups/settings";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import type { GroupPermission, GroupSettings } from "@/lib/up/groups/wire";
import type { ConversationRecord } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";

const S = GROUP_STRINGS.settings;

/**
 * Group info: who may send messages and who may edit the group's details
 * (up-groups GR-2). Admins choose; everyone else reads what was chosen.
 */
export function GroupSettingsSection({ conversation, isAdmin }: { conversation: ConversationRecord; isAdmin: boolean }) {
  const { messenger } = useMessenger();
  const [error, setError] = React.useState<string | null>(null);
  const settings = groupSettings(conversation);
  if (conversation.left) return null;

  const change = async (patch: Partial<GroupSettings>) => {
    if (!messenger) return;
    setError(null);
    try {
      await setGroupSettings(messenger.groups, conversation.id, patch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : S.failed);
    }
  };

  const row = (key: keyof GroupSettings, label: string, help: string) => (
    <div className="flex items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={`group-setting-${key}`} className="block text-sm font-medium">
          {label}
        </label>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      {isAdmin ? (
        <select
          id={`group-setting-${key}`}
          data-testid={`group-setting-${key}`}
          value={settings[key]}
          onChange={(event) => void change({ [key]: event.target.value as GroupPermission })}
          className="h-8 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11"
        >
          <option value="everyone">{S.everyone}</option>
          <option value="admins">{S.admins}</option>
        </select>
      ) : (
        <span id={`group-setting-${key}`} className="text-xs text-muted-foreground" data-testid={`group-setting-${key}`}>
          {settings[key] === "admins" ? S.admins : S.everyone}
        </span>
      )}
    </div>
  );

  return (
    <div className="mb-4 border-y bg-up-pane" data-testid="group-settings">
      <h4 className="flex items-center gap-2 px-5 pt-3 text-xs font-medium text-muted-foreground">
        <Settings2 className="h-3.5 w-3.5" aria-hidden /> {S.heading}
      </h4>
      {row("send", S.send, S.sendHelp)}
      {row("edit", S.edit, S.editHelp)}
      {error && (
        <p className="px-5 pb-3 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
