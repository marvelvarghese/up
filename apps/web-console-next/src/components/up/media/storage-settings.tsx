"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/up/attachments";
import {
  AUTO_DOWNLOAD_CHOICES,
  MEDIA_CLASSES,
  currentNetwork,
  readAutoDownload,
  writeAutoDownload,
  type AutoDownload,
  type AutoDownloadPrefs,
  type MediaClass,
} from "@/lib/up/media/auto-download";
import { KEPT_CAP_BYTES } from "@/lib/up/media/kept-media";
import { scanChatMedia, usageByChat, type ChatUsage } from "@/lib/up/media/media-index";
import { indexedDbPendingUploads, pendingUploadsDatabaseName } from "@/lib/up/media/pending-uploads";
import type { ConversationRecord } from "@/lib/up/message-store";
import { personName } from "@/lib/up/people";
import { useConversations, useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";
import { useKeptMedia } from "./auto-load";

const CLASS_LABEL: Record<MediaClass, { title: string; hint: string }> = {
  photos: { title: "Photos", hint: "Shown in the chat as they arrive." },
  voice: { title: "Voice notes", hint: "Ready to play without waiting." },
  video: { title: "Videos", hint: "Up to 25 MB each." },
  files: { title: "Files", hint: "Up to 25 MB each." },
};
const CHOICE_LABEL: Record<AutoDownload, string> = { always: "Always", wifi: "On Wi-Fi only", never: "Never" };

const panel = "rounded-xl border bg-up-pane p-4";
const heading = "mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground";

interface Usage {
  chats: ChatUsage[];
  other: ChatUsage;
  total: number;
  waiting: number;
  /** What the browser says the whole site uses, where it says. */
  site: number | null;
}

/**
 * Settings, Storage (up-media MD-6): what Up keeps on this device, chat by
 * chat, with a way to clear a chat's downloaded media, and what downloads by
 * itself.
 */
export function StorageSection() {
  const { org, user } = useWorkspace();
  const { messenger } = useMessenger();
  const conversations = useConversations();
  const people = usePeople(org.id);
  const kept = useKeptMedia();
  const [usage, setUsage] = React.useState<Usage | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [prefs, setPrefs] = React.useState<AutoDownloadPrefs>(() => readAutoDownload(user.id));
  const network = React.useMemo(() => currentNetwork(), []);

  const nameOf = (conversation: ConversationRecord | undefined): string => {
    if (!conversation) return "A chat no longer on this device";
    if (conversation.kind === "group") return conversation.groupName || "Group";
    const person = people.data?.people.find((candidate) => candidate.userId === conversation.peerUserId);
    return person ? personName(person) : "Chat";
  };

  const measure = React.useCallback(async () => {
    if (!messenger || !conversations) return;
    const entries = await kept.list().catch(() => []);
    const sizes = new Map(entries.map((entry) => [entry.id, entry.size]));
    const chats: { conversationId: string; attachmentIds: string[] }[] = [];
    for (const conversation of conversations) {
      const found = await scanChatMedia(messenger.store, conversation.id);
      if (found.attachmentIds.length > 0) chats.push({ conversationId: conversation.id, attachmentIds: found.attachmentIds });
    }
    const waiting = await indexedDbPendingUploads(pendingUploadsDatabaseName(org.id, user.id))
      .list()
      .then((list) => list.length)
      .catch(() => 0);
    let site: number | null = null;
    try {
      site = (await navigator.storage?.estimate?.())?.usage ?? null;
    } catch {
      site = null;
    }
    setUsage({ ...usageByChat(sizes, chats), total: entries.reduce((sum, entry) => sum + entry.size, 0), waiting, site });
  }, [messenger, conversations, kept, org.id, user.id]);

  React.useEffect(() => {
    void measure();
  }, [measure]);

  const clear = async (row: ChatUsage, key: string) => {
    setBusy(key);
    try {
      await kept.delete(row.ids);
      await measure();
    } finally {
      setBusy(null);
    }
  };

  const choose = (kind: MediaClass, choice: AutoDownload) => {
    const next = { ...prefs, [kind]: choice };
    setPrefs(next);
    writeAutoDownload(user.id, next);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="storage-section">
      <section className={panel} data-testid="storage-usage" data-ready={usage ? "true" : "false"}>
        <h3 className={heading}>On this device</h3>
        {!usage ? (
          <p className="text-sm text-muted-foreground" role="status">
            Adding it up…
          </p>
        ) : (
          <>
            <p className="text-sm">
              <span className="text-lg font-semibold tabular-nums" data-testid="storage-total">
                {formatBytes(usage.total)}
              </span>{" "}
              of photos, videos, voice notes and files kept from your chats.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              They are kept encrypted, so a photo is downloaded once and not every time you open the chat. Up keeps at most{" "}
              {formatBytes(KEPT_CAP_BYTES)} and drops what you have not opened for longest. Clearing does not delete anything from a chat: it is
              downloaded again when you open it.
              {usage.site !== null && <> Everything Up stores in this browser, message history included: {formatBytes(usage.site)}.</>}
              {usage.waiting > 0 && <> {usage.waiting} waiting to be sent.</>}
            </p>
            {usage.chats.length === 0 && usage.other.count === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground" data-testid="storage-empty">
                Nothing is kept yet.
              </p>
            ) : (
              <ul className="mt-3 divide-y" data-testid="storage-chats">
                {usage.chats.map((row) => (
                  <li key={row.conversationId} className="flex items-center gap-3 py-2.5" data-testid="storage-chat" data-conversation={row.conversationId}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium" data-testid="storage-chat-name">
                        {nameOf(conversations?.find((candidate) => candidate.id === row.conversationId))}
                      </span>
                      <span className="block text-xs text-muted-foreground" data-testid="storage-chat-size">
                        {formatBytes(row.bytes)} · {row.count} {row.count === 1 ? "item" : "items"}
                      </span>
                    </span>
                    <Button variant="outline" size="sm" loading={busy === row.conversationId} onClick={() => void clear(row, row.conversationId)} data-testid="storage-chat-clear">
                      Clear
                    </Button>
                  </li>
                ))}
                {usage.other.count > 0 && (
                  <li className="flex items-center gap-3 py-2.5" data-testid="storage-other">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">From messages no longer here</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatBytes(usage.other.bytes)} · {usage.other.count} {usage.other.count === 1 ? "item" : "items"}
                      </span>
                    </span>
                    <Button variant="outline" size="sm" loading={busy === "other"} onClick={() => void clear(usage.other, "other")} data-testid="storage-other-clear">
                      Clear
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </>
        )}
      </section>

      <section className={panel} data-testid="auto-download">
        <h3 className={heading}>Download by itself</h3>
        <p className="mb-3 text-xs text-muted-foreground" data-testid="auto-download-network">
          {network === "unknown"
            ? "This browser does not say whether it is on Wi-Fi, so “On Wi-Fi only” downloads here unless it reports mobile data or data saving."
            : network === "wifi"
              ? "You are on Wi-Fi now."
              : "You are on mobile data now, or have asked your browser to save data."}{" "}
          What is not downloaded shows its size and a button.
        </p>
        <div className="flex flex-col divide-y">
          {MEDIA_CLASSES.map((kind) => (
            <fieldset key={kind} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3" data-testid={`auto-download-${kind}`}>
              <legend className="sr-only">{CLASS_LABEL[kind].title}</legend>
              <span className="min-w-0" aria-hidden>
                <span className="block text-sm font-medium">{CLASS_LABEL[kind].title}</span>
                <span className="block text-xs text-muted-foreground">{CLASS_LABEL[kind].hint}</span>
              </span>
              <span className="flex overflow-hidden rounded-lg border">
                {AUTO_DOWNLOAD_CHOICES.map((choice) => (
                  <label
                    key={choice}
                    className="cursor-pointer border-l px-3 py-2 text-xs first:border-l-0 has-[:checked]:bg-up-accent has-[:checked]:font-semibold has-[:checked]:text-up-accent-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring"
                  >
                    <input
                      type="radio"
                      name={`auto-download-${kind}`}
                      value={choice}
                      checked={prefs[kind] === choice}
                      onChange={() => choose(kind, choice)}
                      className="sr-only"
                      data-testid={`auto-download-${kind}-${choice}`}
                    />
                    {CHOICE_LABEL[choice]}
                  </label>
                ))}
              </span>
            </fieldset>
          ))}
        </div>
      </section>
    </div>
  );
}
