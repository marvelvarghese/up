"use client";

import * as React from "react";
import type { AttachmentRef } from "@/lib/up/attachments";
import { autoDownloads, currentNetwork, mediaClassOf, readAutoDownload } from "@/lib/up/media/auto-download";
import { indexedDbKeptMedia, type KeptMedia } from "@/lib/up/media/kept-media";
import { indexedDbPendingUploads, pendingUploadsDatabaseName } from "@/lib/up/media/pending-uploads";
import { useAttachmentCache } from "../attachments";
import { useWorkspace } from "../workspace-context";

/** This member's kept media in this workspace (up-media MD-6). */
export function useKeptMedia(): KeptMedia {
  const { org, user } = useWorkspace();
  return React.useMemo(() => indexedDbKeptMedia(pendingUploadsDatabaseName(org.id, user.id)), [org.id, user.id]);
}

/**
 * Whether an attachment may load without being asked (up-media MD-6): when
 * the member's auto-download setting for its kind allows it on this
 * network, or when it is already on this device (kept, waiting to upload, or
 * just sent), which costs no download. Otherwise `held` is true and the
 * bubble shows the size and a button that calls `want`.
 */
export function useAutoLoad(attachment: AttachmentRef): { enabled: boolean; held: boolean; want: () => void } {
  const { org, user } = useWorkspace();
  const cache = useAttachmentCache();
  const kept = useKeptMedia();
  const allowed = React.useMemo(
    () => autoDownloads(readAutoDownload(user.id)[mediaClassOf(attachment)], currentNetwork()),
    // The setting is read when the bubble appears; changing it applies to what is shown next.
    [user.id, attachment.kind, Boolean(attachment.video)],
  );
  const [wanted, setWanted] = React.useState(false);
  const [local, setLocal] = React.useState(() => Boolean(cache?.has(attachment)));
  const { id } = attachment;
  React.useEffect(() => {
    if (allowed || local) return;
    let live = true;
    void (async () => {
      const here =
        Boolean(cache?.has(attachment)) ||
        (await kept.has(id).catch(() => false)) ||
        Boolean(await indexedDbPendingUploads(pendingUploadsDatabaseName(org.id, user.id)).get(id).catch(() => undefined));
      if (live && here) setLocal(true);
    })();
    return () => {
      live = false;
    };
  }, [allowed, local, id, kept, cache, org.id, user.id]);
  const enabled = allowed || wanted || local;
  return { enabled, held: !enabled, want: React.useCallback(() => setWanted(true), []) };
}

/** Fetch ahead, quietly, what the setting allows (a voice note, a video), so pressing play does not wait. */
export function usePrefetch(attachment: AttachmentRef): void {
  const cache = useAttachmentCache();
  const { user } = useWorkspace();
  const { digest } = attachment;
  React.useEffect(() => {
    if (!cache || !autoDownloads(readAutoDownload(user.id)[mediaClassOf(attachment)], currentNetwork())) return;
    void cache.url(attachment).catch(() => undefined);
  }, [cache, digest, user.id]);
}
