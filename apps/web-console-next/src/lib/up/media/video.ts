/**
 * What Up needs to know about a picked video before sending it (up-media
 * MD-3): its size on screen, its length, and its first frame as a picture.
 * The video itself is sent as it is; nothing here transcodes.
 *
 * Browser-only: a <video> element decodes, a canvas takes the frame.
 */
import { t } from "../../i18n";

export interface VideoProbe {
  width: number;
  height: number;
  durationMs: number;
  /** The first frame, at most POSTER_MAX_SIDE on its longer side. */
  poster: HTMLCanvasElement;
}

export const POSTER_MAX_SIDE = 640;
/** Where the "first frame" is taken: a little in, because many videos open on black. */
export const POSTER_AT_SECONDS = 0.1;

function once(target: EventTarget, names: string[], ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = (name: string | null) => {
      clearTimeout(timer);
      for (const n of [...names, "error"]) target.removeEventListener(n, listeners[n]!);
      if (name === null || name === "error") reject(new Error(t("video.thisBrowserCannotPlayThatVideo")));
      else resolve(name);
    };
    const listeners: Record<string, () => void> = {};
    for (const n of [...names, "error"]) {
      listeners[n] = () => done(n);
      target.addEventListener(n, listeners[n]!);
    }
    const timer = setTimeout(() => done(null), ms);
  });
}

/** The poster's size: the frame scaled down to fit, never up. */
export function posterSize(width: number, height: number, max = POSTER_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Where to take the poster from, for a video `duration` seconds long. */
export function posterTime(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? Math.min(POSTER_AT_SECONDS, duration / 2) : 0;
}

/**
 * Decode enough of the video to know its size and length and to draw a
 * frame. Rejects when this browser cannot play it (a codec it lacks), or
 * does not get there in `timeoutMs`.
 */
export async function probeVideo(file: Blob, timeoutMs = 8000): Promise<VideoProbe> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const loaded = once(video, ["loadedmetadata"], timeoutMs);
    video.src = url;
    await loaded;
    if (video.videoWidth < 1 || video.videoHeight < 1) throw new Error(t("video.thatFileHasNoPicture"));

    // A recording straight from a browser often has no length written in it: seeking past the end finds it.
    if (!Number.isFinite(video.duration)) {
      const found = once(video, ["durationchange", "seeked"], 3000).catch(() => "");
      video.currentTime = 1e101;
      await found;
    }
    const duration = Number.isFinite(video.duration) ? video.duration : 0;

    const seeked = once(video, ["seeked"], timeoutMs).catch(() => "");
    video.currentTime = posterTime(duration);
    await seeked;
    if (video.readyState < 2) {
      // Some phones hand over no frame until the video has played.
      const playing = once(video, ["loadeddata", "timeupdate"], 3000).catch(() => "");
      void video.play().catch(() => undefined);
      await playing;
      video.pause();
    }
    if (video.readyState < 2) throw new Error(t("video.thisBrowserCannotPlayThatVideo"));

    const { width, height } = posterSize(video.videoWidth, video.videoHeight);
    const poster = document.createElement("canvas");
    poster.width = width;
    poster.height = height;
    const context = poster.getContext("2d");
    if (!context) throw new Error(t("video.thisBrowserCannotDrawPictures"));
    context.drawImage(video, 0, 0, width, height);
    return { width: video.videoWidth, height: video.videoHeight, durationMs: Math.round(duration * 1000), poster };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
