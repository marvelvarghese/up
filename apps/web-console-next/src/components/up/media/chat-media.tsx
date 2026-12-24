"use client";

import { locale, t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { ChevronRight, Images, Link2, Play, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDuration, isVideo, thumbnailUrl } from "@/lib/up/attachments";
import { previewHost } from "@/lib/up/media/links";
import { scanChatMedia, type ChatMedia, type LinkItem, type MediaItem } from "@/lib/up/media/media-index";
import { AttachmentView, ImageAttachment } from "../attachments";
import { useMessenger } from "../messenger-provider";
import { PhotoViewer } from "./album";
import { VideoAttachment } from "./video";

/** The row in contact info and group info that opens a chat's media, links and files. */
export function ChatMediaRow({ href }: { href: string }) {
  return (
    <Link href={href} data-testid="chat-media-row" className="flex items-center gap-4 px-5 py-3.5 outline-none hover:bg-up-row focus-visible:bg-up-row">
      <Images className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{t("chatMedia.mediaLinksAndFiles")}</span>
        <span className="block text-xs text-muted-foreground">{t("chatMedia.whatHasBeenSharedInThis")}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}

type Tab = "media" | "links" | "files";
const TABS: { id: Tab; label: string }[] = [
  { id: "media", get label() { return t("chatMedia.media"); } },
  { id: "links", get label() { return t("chatMedia.links"); } },
  { id: "files", get label() { return t("chatMedia.files"); } },
];

const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });

/**
 * A chat's photos and videos, links, and files and voice notes (up-media
 * MD-6), read from this device's history: nothing is asked of the server to
 * list them. Opening one loads it as it would in the thread.
 */
export function ChatMediaPanel({ conversationId, nameOf }: { conversationId: string; nameOf: (userId: string) => string }) {
  const { messenger } = useMessenger();
  const [tab, setTab] = React.useState<Tab>("media");
  const [found, setFound] = React.useState<ChatMedia | null>(null);
  const [done, setDone] = React.useState(false);

  React.useEffect(() => {
    if (!messenger) return;
    let live = true;
    setFound(null);
    setDone(false);
    void scanChatMedia(messenger.store, conversationId, (soFar) => {
      if (live) setFound({ ...soFar, media: [...soFar.media], files: [...soFar.files], links: [...soFar.links] });
      return live;
    }).then((all) => {
      if (!live) return;
      setFound(all);
      setDone(true);
    });
    return () => {
      live = false;
    };
  }, [messenger, conversationId]);

  const counts: Record<Tab, number> = { media: found?.media.length ?? 0, links: found?.links.length ?? 0, files: found?.files.length ?? 0 };
  return (
    <div data-testid="chat-media" data-ready={done ? "true" : "false"}>
      <div role="tablist" aria-label={t("chatMedia.mediaLinksAndFiles")} className="sticky top-0 z-10 flex border-b bg-up-pane">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`chat-media-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`chat-media-panel-${id}`}
            data-testid={`chat-media-tab-${id}`}
            onClick={() => setTab(id)}
            className={cn(
              "min-h-11 flex-1 border-b-2 px-2 text-sm outline-none focus-visible:bg-up-row",
              tab === id ? "border-up-accent font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
            <span className="ms-1 text-xs tabular-nums text-muted-foreground" data-testid={`chat-media-count-${id}`}>
              {counts[id]}
            </span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`chat-media-panel-${tab}`} aria-labelledby={`chat-media-tab-${tab}`} className="p-3">
        {!found ? (
          <p className="p-6 text-center text-sm text-muted-foreground" role="status">
            {t("chatMedia.lookingThroughThisChat")}
          </p>
        ) : counts[tab] === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground" data-testid="chat-media-empty">
            {tab === "media" ? t("chatMedia.noPhotosOrVideosInThis") : tab === "links" ? t("chatMedia.noLinksInThisChatYet") : t("chatMedia.noFilesOrVoiceNotesIn")}
          </p>
        ) : tab === "media" ? (
          <MediaGrid items={found.media} />
        ) : tab === "links" ? (
          <ul className="flex flex-col gap-2" data-testid="chat-media-links">
            {found.links.map((item, i) => (
              <LinkRow key={`${item.messageId}-${i}`} item={item} who={item.mine ? "You" : nameOf(item.senderUserId)} />
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="chat-media-files">
            {found.files.map((item) => (
              <li key={item.messageId} data-testid="chat-media-file">
                <AttachmentView attachment={item.attachment} />
                <p className="px-1 text-[11px] text-muted-foreground">
                  {item.mine ? t("common.you") : nameOf(item.senderUserId)} · {day(item.at)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function MediaGrid({ items }: { items: readonly MediaItem[] }) {
  const photos = React.useMemo(() => items.filter((item) => item.attachment.kind === "image"), [items]);
  const [photo, setPhoto] = React.useState<number | null>(null);
  const [video, setVideo] = React.useState<MediaItem | null>(null);
  return (
    <>
      <ul className="grid grid-cols-3 gap-0.5" data-testid="chat-media-grid">
        {items.map((item) => (
          <li key={item.messageId} className="relative aspect-square overflow-hidden rounded-sm" data-testid="chat-media-tile" data-kind={isVideo(item.attachment) ? "video" : "photo"}>
            {isVideo(item.attachment) ? (
              <VideoTile item={item} onOpen={() => setVideo(item)} />
            ) : (
              <ImageAttachment attachment={item.attachment} fill onOpenImage={() => setPhoto(photos.indexOf(item))} />
            )}
          </li>
        ))}
      </ul>
      {photo !== null && photo >= 0 && <PhotoViewer photos={photos.map((item) => item.attachment)} start={photo} onClose={() => setPhoto(null)} />}
      {video && (
        <div role="dialog" aria-modal="true" aria-label={t("common.video")} className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-4" data-testid="chat-media-video" onClick={() => setVideo(null)}>
          <div onClick={(event) => event.stopPropagation()}>
            <VideoAttachment attachment={video.attachment} />
          </div>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={() => setVideo(null)}
            className="absolute end-3 top-[calc(env(safe-area-inset-top)+0.75rem)] grid h-11 w-11 place-items-center rounded-full bg-black/50 text-white outline-none hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      )}
    </>
  );
}

function VideoTile({ item, onOpen }: { item: MediaItem; onOpen: () => void }) {
  const poster = item.attachment.thumbnail ? thumbnailUrl(item.attachment.thumbnail) : null;
  const length = item.attachment.video?.durationMs;
  return (
    <button type="button" onClick={onOpen} aria-label={length ? t("chatMedia.openVideoLength", { length: formatDuration(length) }) : t("chatMedia.openVideo")} className="relative block h-full w-full bg-neutral-900 outline-none focus-visible:ring-2 focus-visible:ring-up-accent">
      {poster && <img src={poster} alt="" className="h-full w-full object-cover" />}
      <span className="absolute inset-0 grid place-items-center">
        <span className="grid h-9 w-9 place-items-center rounded-full bg-black/60 text-white">
          <Play className="h-4 w-4 translate-x-px fill-current" aria-hidden />
        </span>
      </span>
      {length ? <span className="absolute bottom-1 start-1 rounded bg-black/60 px-1 py-0.5 text-[10px] leading-none tabular-nums text-white">{formatDuration(length)}</span> : null}
    </button>
  );
}

function LinkRow({ item, who }: { item: LinkItem; who: string }) {
  const image = item.preview?.image ? thumbnailUrl(item.preview.image) : null;
  return (
    <li data-testid="chat-media-link">
      <a
        href={item.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        referrerPolicy="no-referrer"
        className="flex items-center gap-3 rounded-lg bg-black/5 p-2 outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/10 dark:hover:bg-white/15"
      >
        <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-up-pane text-muted-foreground">
          {image ? <img src={image} alt="" className="h-full w-full object-cover" /> : <Link2 className="h-5 w-5" aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span dir="auto" className="up-line block truncate text-sm font-medium">{item.preview?.title ?? item.href}</span>
          <span dir="auto" className="up-line block truncate text-xs text-muted-foreground">{previewHost(item.href)}</span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {who} · {day(item.at)}
          </span>
        </span>
      </a>
    </li>
  );
}
