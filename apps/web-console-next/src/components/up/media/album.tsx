"use client";

import { rightToLeft, t } from "@/lib/i18n";
import * as React from "react";
import { Overlay } from "../a11y/overlay";
import { AlertTriangle, ChevronLeft, ChevronRight, Clock, Loader2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { thumbnailUrl, type AttachmentRef } from "@/lib/up/attachments";
import { albumGrid } from "@/lib/up/media/albums";
import type { StoredMessage } from "@/lib/up/message-store";
import { ImageAttachment, useAttachmentUrl } from "../attachments";

/**
 * Photos sent together, as one grid in one bubble (up-media MD-1): up to four
 * tiles, the last saying how many more there are. A press opens the viewer at
 * that photo. The sender sees which photos are still going or did not go.
 */
export function AlbumView({ album, onRetry }: { album: readonly StoredMessage[]; onRetry?: (id: string) => void }) {
  const [open, setOpen] = React.useState<number | null>(null);
  const grid = albumGrid(album.length);
  const refs = React.useMemo(() => album.map((message) => message.attachment!).filter(Boolean), [album]);
  return (
    <>
      <div
        className="mb-1 grid w-[min(280px,70vw)] gap-0.5 overflow-hidden rounded-md"
        style={{ gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))` }}
        data-testid="bubble-album"
        data-count={album.length}
      >
        {album.slice(0, grid.shown).map((message, i) => {
          const last = i === grid.shown - 1 && grid.more > 0;
          return (
            <div
              key={message.id}
              className={cn("relative", grid.wideFirst && i === 0 ? "col-span-2 aspect-[2/1]" : "aspect-square")}
              data-testid="album-tile"
              data-message-id={message.id}
            >
              <ImageAttachment attachment={message.attachment!} fill onOpenImage={() => setOpen(i)}>
                {last && (
                  <span
                    className="pointer-events-none absolute inset-0 grid place-items-center bg-black/55 text-xl font-semibold text-white"
                    data-testid="album-more"
                  >
                    +{grid.more}
                  </span>
                )}
                {message.mine && message.status === "failed" && (
                  <button
                    type="button"
                    onClick={() => onRetry?.(message.id)}
                    aria-label={t("album.notSentTryAgain")}
                    data-testid="album-retry"
                    className="absolute bottom-1 start-1 grid h-7 w-7 place-items-center rounded-full bg-destructive text-destructive-foreground"
                  >
                    <AlertTriangle className="h-4 w-4" />
                  </button>
                )}
                {message.mine && message.status === "pending" && (
                  <span className="pointer-events-none absolute bottom-1 start-1 grid h-5 w-5 place-items-center rounded-full bg-black/50 text-white" data-testid="album-pending" aria-label={t("album.sending")}>
                    <Clock className="h-3 w-3" />
                  </span>
                )}
              </ImageAttachment>
            </div>
          );
        })}
      </div>
      {open !== null && <PhotoViewer photos={refs} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Photos full screen, one at a time, with next and previous. */
export function PhotoViewer({ photos, start, onClose }: { photos: readonly AttachmentRef[]; start: number; onClose: () => void }) {
  const [at, setAt] = React.useState(Math.min(Math.max(0, start), photos.length - 1));
  const many = photos.length > 1;
  const go = React.useCallback((step: number) => setAt((value) => (value + step + photos.length) % photos.length), [photos.length]);
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowRight") go(rightToLeft() ? -1 : 1);
      else if (event.key === "ArrowLeft") go(rightToLeft() ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, go]);
  const photo = photos[at];
  if (!photo) return null;
  const button =
    "grid h-11 w-11 place-items-center rounded-full bg-black/50 text-white outline-none hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white";
  return (
    <Overlay
      label={many ? t("album.photoOf", { number: at + 1, count: photos.length }) : t("common.photo")}
      onClose={onClose}
      className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-4"
      onClick={onClose}
      data-testid="image-lightbox"
      data-index={at}
    >
      <ViewerPhoto key={photo.digest} photo={photo} />
      <button
        type="button"
        aria-label={t("common.close")}
        data-testid="viewer-close"
        className={cn(button, "absolute end-3 top-[calc(env(safe-area-inset-top)+0.75rem)]")}
        onClick={onClose}
      >
        <X className="h-5 w-5" />
      </button>
      {many && (
        <>
          <button
            type="button"
            aria-label={t("album.previousPhoto")}
            data-testid="viewer-previous"
            className={cn(button, "absolute start-3 top-1/2 -translate-y-1/2")}
            onClick={(event) => {
              event.stopPropagation();
              go(-1);
            }}
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label={t("album.nextPhoto")}
            data-testid="viewer-next"
            className={cn(button, "absolute end-3 top-1/2 -translate-y-1/2")}
            onClick={(event) => {
              event.stopPropagation();
              go(1);
            }}
          >
            <ChevronRight className="h-5 w-5" />
          </button>
          <p className="absolute bottom-[calc(env(safe-area-inset-bottom)+1rem)] left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-xs tabular-nums text-white" aria-hidden>
            {at + 1} / {photos.length}
          </p>
        </>
      )}
    </Overlay>
  );
}

function ViewerPhoto({ photo }: { photo: AttachmentRef }) {
  const state = useAttachmentUrl(photo);
  const url = state !== null && "url" in state ? state.url : null;
  const failed = state !== null && "error" in state;
  const preview = React.useMemo(() => (photo.thumbnail ? thumbnailUrl(photo.thumbnail) : null), [photo.thumbnail]);
  const shown = url ?? preview;
  return (
    <div className="relative grid max-h-full max-w-full place-items-center" data-loaded={url ? "full" : "preview"}>
      {shown && (
        <img
          src={shown}
          alt={t("common.photo")}
          className={cn("max-h-[calc(100dvh-2rem)] max-w-full object-contain", !url && "w-[min(90vw,40rem)] blur-sm")}
          data-testid="viewer-photo"
        />
      )}
      {!url &&
        (failed ? (
          <AlertTriangle className="absolute h-7 w-7 rounded-full bg-black/50 p-1 text-white" aria-label={t("album.couldntOpenThisPhoto")} />
        ) : (
          <Loader2 className="absolute h-7 w-7 animate-spin text-white" aria-label={t("common.loading")} />
        ))}
    </div>
  );
}
