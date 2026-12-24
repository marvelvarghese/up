"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { AlertTriangle, Download, Loader2, Maximize2, Play } from "lucide-react";
import { formatBytes, formatDuration, thumbnailUrl, type AttachmentRef } from "@/lib/up/attachments";
import { useAttachmentUrl } from "../attachments";
import { usePrefetch } from "./auto-load";

/** The bubble's box for a video of this size: at most 280 x 320, 16:9 when the size is not known. */
export function videoBox(width: number | undefined, height: number | undefined): { width: number; height: number } {
  const w = width ?? 320;
  const h = height ?? 180;
  const scale = Math.min(1, 280 / w, 320 / h);
  return { width: Math.max(120, Math.round(w * scale)), height: Math.max(90, Math.round(h * scale)) };
}

type FullscreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/**
 * A video in the thread (up-media MD-3): its first frame from the encrypted
 * message at once, with its length and size. Nothing is downloaded until the
 * member presses play; then the file is fetched, checked, decrypted and
 * played here, from a `blob:` URL, with a button for full screen.
 */
export function VideoAttachment({ attachment }: { attachment: AttachmentRef }) {
  const [wanted, setWanted] = React.useState(false);
  const [broken, setBroken] = React.useState(false);
  // Fetched ahead when the auto-download setting allows video (MD-6); it still plays only on a press.
  usePrefetch(attachment);
  const state = useAttachmentUrl(attachment, wanted);
  const url = state !== null && "url" in state ? state.url : null;
  const failed = state !== null && "error" in state;
  const poster = React.useMemo(() => (attachment.thumbnail ? thumbnailUrl(attachment.thumbnail) : null), [attachment.thumbnail]);
  const player = React.useRef<FullscreenVideo>(null);
  const size = videoBox(attachment.width, attachment.height);
  const length = attachment.video?.durationMs ? formatDuration(attachment.video.durationMs) : null;
  const name = attachment.name ?? t("common.video");

  const fullScreen = () => {
    const video = player.current;
    if (!video) return;
    // iPhones only know their own full-screen player.
    if (video.requestFullscreen) void video.requestFullscreen().catch(() => video.webkitEnterFullscreen?.());
    else video.webkitEnterFullscreen?.();
  };

  const badge = "rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-white";
  return (
    <div
      className="relative mb-1 overflow-hidden rounded-md bg-neutral-900"
      style={size}
      data-testid="bubble-video"
      data-state={url ? (broken ? "unplayable" : "playing") : failed ? "failed" : wanted ? "loading" : "poster"}
    >
      {url && !broken ? (
        <>
          <video
            ref={player}
            src={url}
            {...(poster ? { poster } : {})}
            controls
            autoPlay
            playsInline
            preload="metadata"
            className="h-full w-full bg-black object-contain"
            data-testid="video-player"
            aria-label={name}
            onError={() => setBroken(true)}
          />
          <button
            type="button"
            onClick={fullScreen}
            aria-label={t("video.fullScreen")}
            data-testid="video-fullscreen"
            className="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-white"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </>
      ) : (
        <>
          {poster && <img src={poster} alt="" className="h-full w-full object-cover" data-testid="video-poster" />}
          <div className="absolute inset-0 grid place-items-center">
            {url && broken ? (
              <div className="flex flex-col items-center gap-2 px-3 text-center text-xs text-white">
                <span className="rounded bg-black/60 px-2 py-1" data-testid="video-unplayable">
                  {t("video.thisBrowserCantPlayThisVideo")}
                </span>
                <a
                  href={url}
                  download={name}
                  data-testid="video-download"
                  className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 font-medium text-neutral-900 outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden /> {t("video.saveIt")}
                </a>
              </div>
            ) : failed ? (
              <button
                type="button"
                onClick={() => setWanted(true)}
                className="grid h-12 w-12 place-items-center rounded-full bg-black/60 text-white"
                aria-label={t("video.couldntOpenThisVideo")}
                disabled
              >
                <AlertTriangle className="h-5 w-5" />
              </button>
            ) : wanted ? (
              <span className="grid h-12 w-12 place-items-center rounded-full bg-black/60 text-white" aria-label={t("common.loading")} role="status">
                <Loader2 className="h-5 w-5 animate-spin" />
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setWanted(true)}
                aria-label={length ? t("video.playVideoLength", { length, size: formatBytes(attachment.size) }) : t("video.playVideo", { size: formatBytes(attachment.size) })}
                data-testid="video-play"
                className="grid h-12 w-12 place-items-center rounded-full bg-black/60 text-white outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-white"
              >
                <Play className="h-5 w-5 translate-x-px fill-current" />
              </button>
            )}
          </div>
          {!(url && broken) && (
            <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between" aria-hidden>
              <span className={badge} data-testid="video-length">
                {length ?? t("common.video")}
              </span>
              <span className={badge} data-testid="video-size">
                {formatBytes(attachment.size)}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
