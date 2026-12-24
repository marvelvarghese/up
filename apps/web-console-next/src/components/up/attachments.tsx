"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { FileText, Download, Loader2, AlertTriangle, X } from "lucide-react";
import { Overlay } from "./a11y/overlay";
import { useSession } from "@/lib/session";
import { AttachmentCache, formatBytes, isVideo, thumbnailUrl, type AttachmentRef } from "@/lib/up/attachments";
import { indexedDbKeptMedia, verifiedKept } from "@/lib/up/media/kept-media";
import { indexedDbPendingUploads, pendingUploadsDatabaseName } from "@/lib/up/media/pending-uploads";
import { useAutoLoad } from "./media/auto-load";
import { VideoAttachment } from "./media/video";
import { VoiceAttachment } from "./media/voice";
import { AttachmentGone, goneText, asGone, isGone } from "@/lib/up/actions/gone";
import { useMessenger } from "./messenger-provider";
import { useWorkspace } from "./workspace-context";

const Ctx = React.createContext<AttachmentCache | null>(null);

/**
 * Encrypted attachments for one workspace (UP5): downloaded with the session
 * as ciphertext, checked against the digest in the message, decrypted here,
 * and shown from object URLs kept for the page's life.
 */
export function AttachmentProvider({ orgId, children }: { orgId: string; children: React.ReactNode }) {
  const { client } = useSession();
  const { user } = useWorkspace();
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const cache = React.useMemo(
    () =>
      new AttachmentCache(async (id, ref) => {
        // This member's own attachment, still waiting to be uploaded (up-media MD-1): it is on this device.
        const pending = await indexedDbPendingUploads(pendingUploadsDatabaseName(orgId, user.id))
          .get(id)
          .catch(() => undefined);
        if (pending) return pending.ciphertext;
        // Kept on this device from an earlier download (up-media MD-6): no request at all.
        const kept = indexedDbKeptMedia(pendingUploadsDatabaseName(orgId, user.id));
        const here = await verifiedKept(kept, id, ref.digest);
        if (here) return here;
        const response = await clientRef.current.messaging.getAttachment(orgId, id).catch((error: unknown) => {
          throw asGone(error);
        });
        if (!response.bytes) throw new AttachmentGone();
        const bytes = new Uint8Array(response.bytes);
        // Kept as it came, ciphertext; a failure to keep it is not a failure to show it.
        void kept.put(id, bytes).catch(() => undefined);
        return bytes;
      }),
    [orgId, user.id],
  );
  // The object URLs go with the provider (HD-10): sign-out, another workspace, another account.
  React.useEffect(() => () => cache.dispose(), [cache]);
  return <Ctx.Provider value={cache}>{children}</Ctx.Provider>;
}

export function useAttachmentCache(): AttachmentCache | null {
  return React.useContext(Ctx);
}

type State = { url: string } | { error: true; gone?: boolean } | null;

export function useAttachmentUrl(ref: AttachmentRef, enabled = true): State {
  const cache = React.useContext(Ctx);
  const [state, setState] = React.useState<State>(null);
  React.useEffect(() => {
    if (!cache || !enabled) return;
    let live = true;
    setState(null);
    cache.url(ref).then(
      (url) => live && setState({ url }),
      (error: unknown) => live && setState({ error: true, gone: isGone(error) }),
    );
    // While this view shows it, the cache does not let it go (HD-10).
    const release = cache.retain(ref.digest);
    return () => {
      live = false;
      release();
    };
  }, [cache, ref, enabled]);
  return state;
}

/**
 * Let go of the files of messages that are gone (deleted, or their timer
 * ran out) while their chat is on screen (HD-10). A message that only
 * scrolled out of the part of the history being shown is not gone: this
 * listens for the messenger saying so, not for the list getting shorter.
 */
export function useForgetRemovedAttachments(messages: readonly { id: string; attachment?: AttachmentRef }[]): void {
  const cache = React.useContext(Ctx);
  const { messenger } = useMessenger();
  const shown = React.useRef(new Map<string, string>());
  React.useEffect(() => {
    for (const message of messages) if (message.attachment) shown.current.set(message.id, message.attachment.digest);
  }, [messages]);
  React.useEffect(() => {
    if (!cache || !messenger) return;
    const known = shown.current;
    const off = messenger.subscribe((event) => {
      if (event.type !== "removed") return;
      for (const id of event.ids) {
        const digest = known.get(id);
        if (digest === undefined) continue;
        known.delete(id);
        // Still shown under another message (forwarded, or an album's copy): keep it.
        if (![...known.values()].includes(digest)) cache.forget(digest);
      }
    });
    return () => {
      off();
      known.clear();
    };
  }, [cache, messenger]);
}

/**
 * True once `element` has come near the viewport (UP-20): a photo's file is
 * downloaded only then, so opening a long chat does not fetch every picture
 * in its history. Without IntersectionObserver, at once.
 */
function useSeen(element: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    if (seen) return;
    const node = element.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, seen]);
  return seen;
}

/**
 * A photo: its preview at once, the file once the bubble is near the screen.
 * `fill`: take the size of the box it is put in (an album's tile, MD-1) and
 * open on a press whether or not the file has arrived.
 */
export function ImageAttachment({
  attachment,
  onOpenImage,
  fill = false,
  children,
}: {
  attachment: AttachmentRef;
  onOpenImage?: ((url: string) => void) | undefined;
  fill?: boolean;
  children?: React.ReactNode;
}) {
  const box = React.useRef<HTMLDivElement>(null);
  const seen = useSeen(box);
  const auto = useAutoLoad(attachment);
  const state = useAttachmentUrl(attachment, seen && auto.enabled);
  const failed = state !== null && "error" in state;
  const gone = state !== null && "error" in state && state.gone === true;
  const url = state !== null && "url" in state ? state.url : null;
  const preview = React.useMemo(() => (attachment.thumbnail ? thumbnailUrl(attachment.thumbnail) : null), [attachment.thumbnail]);

  const w = attachment.width ?? 320;
  const h = attachment.height ?? 240;
  const scale = Math.min(1, 280 / w, 320 / h);
  const size = { width: Math.round(w * scale), height: Math.round(h * scale) };
  const shown = url ?? preview;
  return (
    <div
      ref={box}
      className={fill ? "relative h-full w-full overflow-hidden bg-black/5 dark:bg-white/10" : "relative mb-1 overflow-hidden rounded-md bg-black/5 dark:bg-white/10"}
      style={fill ? undefined : size}
      data-testid="bubble-image"
      data-loaded={url ? "full" : preview ? "preview" : "none"}
    >
      {shown ? (
        <button type="button" className="block h-full w-full" onClick={() => (url || fill) && onOpenImage?.(url ?? "")} aria-label={t("attachments.openPhoto")} disabled={!url && !fill}>
          <img src={shown} alt={t("common.photo")} className="h-full w-full object-cover" />
        </button>
      ) : null}
      {!url && (
        <div className={`absolute inset-0 grid place-items-center ${shown ? "" : "text-muted-foreground"}`}>
          {gone ? (
            <span className={`rounded-md px-2 py-1 text-xs ${shown ? "bg-black/60 text-white" : ""}`} data-testid="attachment-gone">{goneText()}</span>
          ) : auto.held ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                auto.want();
              }}
              aria-label={t("attachments.downloadPhoto", { size: formatBytes(attachment.size) })}
              data-testid="attachment-download"
              className="inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium text-white outline-none hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-white"
            >
              <Download className="h-3.5 w-3.5" aria-hidden /> {formatBytes(attachment.size)}
            </button>
          ) : failed ? (
            <AlertTriangle className={`h-5 w-5 ${shown ? "rounded-full bg-black/50 p-0.5 text-white" : ""}`} aria-label={t("attachments.couldntOpenThisPhoto")} />
          ) : (
            <Loader2 className={`h-5 w-5 animate-spin ${shown ? "rounded-full bg-black/40 p-0.5 text-white" : ""}`} aria-label={t("common.loading")} />
          )}
        </div>
      )}
      {children}
    </div>
  );
}

/** The attachment part of a bubble: an image, a video, a voice note player, or a file row. */
export function AttachmentView({ attachment, onOpenImage }: { attachment: AttachmentRef; onOpenImage?: (url: string) => void }) {
  if (attachment.kind === "image") return <ImageAttachment attachment={attachment} onOpenImage={onOpenImage} />;
  if (isVideo(attachment)) return <VideoAttachment attachment={attachment} />;
  if (attachment.kind === "voice") return <VoiceAttachment attachment={attachment} />;
  return <FileAttachment attachment={attachment} />;
}

function FileAttachment({ attachment }: { attachment: AttachmentRef }) {
  const auto = useAutoLoad(attachment);
  const state = useAttachmentUrl(attachment, auto.enabled);
  const failed = state !== null && "error" in state;
  const gone = state !== null && "error" in state && state.gone === true;
  const url = state !== null && "url" in state ? state.url : null;
  // A file fetched because its download button was pressed is saved as soon as it is here.
  const save = React.useRef<HTMLAnchorElement>(null);
  const asked = React.useRef(false);
  React.useEffect(() => {
    if (!url || !asked.current) return;
    asked.current = false;
    save.current?.click();
  }, [url]);

  const name = attachment.name ?? t("common.file");
  return (
    <div className="mb-1 flex min-w-[220px] items-center gap-2 rounded-md bg-black/5 p-2 dark:bg-white/10" data-testid="bubble-file">
      <FileText className="h-8 w-8 shrink-0 text-up-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <p dir="auto" className="up-line truncate text-sm font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{gone ? <span data-testid="attachment-gone">{goneText()}</span> : formatBytes(attachment.size)}</p>
      </div>
      {url ? (
        <a ref={save} href={url} download={name} aria-label={t("attachments.download", { name })} data-testid="bubble-file-download" className="grid h-8 w-8 place-items-center rounded-full hover:bg-black/10 dark:hover:bg-white/15">
          <Download className="h-4 w-4" />
        </a>
      ) : auto.held ? (
        <button
          type="button"
          onClick={() => {
            asked.current = true;
            auto.want();
          }}
          aria-label={t("attachments.download2", { name, size: formatBytes(attachment.size) })}
          data-testid="bubble-file-fetch"
          className="grid h-8 w-8 place-items-center rounded-full outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/15"
        >
          <Download className="h-4 w-4" />
        </button>
      ) : failed ? (
        <AlertTriangle className="h-4 w-4 text-muted-foreground" aria-label={t("attachments.couldntOpenThisFile")} />
      ) : (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={t("common.loading")} />
      )}
    </div>
  );
}

/** A full-screen view of an opened photo. */
export function ImageLightbox({ url, onClose }: { url: string; onClose: () => void }) {
  return (
    <Overlay label={t("common.photo")} onClose={onClose} className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-4 outline-none" onClick={onClose} data-testid="image-lightbox">
      <img src={url} alt={t("common.photo")} className="max-h-full max-w-full object-contain" />
      <button
        type="button"
        aria-label={t("common.close")}
        data-testid="lightbox-close"
        className="absolute end-3 top-[calc(env(safe-area-inset-top)+0.75rem)] grid h-11 w-11 place-items-center rounded-full bg-black/50 text-white outline-none hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white"
        onClick={onClose}
      >
        <X className="h-5 w-5" />
      </button>
    </Overlay>
  );
}
