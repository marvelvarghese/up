"use client";

import * as React from "react";
import { Link2, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { makeThumbnail, thumbnailUrl } from "@/lib/up/attachments";
import { canvasEncoder, loadImage } from "@/lib/up/image";
import {
  firstWebLink,
  linkify,
  previewHost,
  previewImageDecodable,
  readLinkPreviewsPref,
  shownSite,
  validateLinkPreview,
  writeLinkPreviewsPref,
  type LinkPreview,
} from "@/lib/up/media/links";
import { useWorkspace } from "../workspace-context";

/** Every link opens in a new tab and tells the site nothing about where it was pressed. */
const OUT = { target: "_blank", rel: "noopener noreferrer nofollow", referrerPolicy: "no-referrer" } as const;

/**
 * Message text with its web addresses, email addresses and phone numbers as
 * links (up-media MD-5). The text is rendered as text; only the address that
 * `linkify` built is ever used as a link's target.
 */
export function LinkedText({ text }: { text: string }) {
  const segments = React.useMemo(() => linkify(text), [text]);
  return (
    <>
      {segments.map((segment, i) =>
        segment.type === "text" ? (
          <React.Fragment key={i}>{segment.text}</React.Fragment>
        ) : (
          <a
            key={i}
            href={segment.href}
            {...(segment.kind === "web" ? OUT : {})}
            data-testid="message-link"
            data-kind={segment.kind}
            className="underline decoration-current/40 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(event) => event.stopPropagation()}
          >
            {segment.text}
          </a>
        ),
      )}
    </>
  );
}

/**
 * The card a message's link carries. Drawn from what is in the message and
 * nothing else: the picture is a `data:` image, so showing the card makes no
 * request to anyone. Shown only while the message's text still has that
 * address in it (an edit can take it out).
 */
export function LinkPreviewCard({ preview, body, className }: { preview: LinkPreview; body?: string | undefined; className?: string }) {
  const image = React.useMemo(() => (preview.image ? thumbnailUrl(preview.image) : null), [preview.image]);
  const present = React.useMemo(
    () => body === undefined || linkify(body).some((segment) => segment.type === "link" && segment.kind === "web" && segment.href === preview.url),
    [body, preview.url],
  );
  if (!present) return null;
  return (
    <a
      href={preview.url}
      {...OUT}
      data-testid="link-preview"
      className={cn(
        "mb-1.5 flex w-[min(300px,68vw)] max-w-full flex-col overflow-hidden rounded-lg bg-black/5 text-left outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/10 dark:hover:bg-white/15",
        className,
      )}
    >
      {image && <img src={image} alt="" className="max-h-40 w-full object-cover" data-testid="link-preview-image" />}
      <span className="flex flex-col gap-0.5 border-l-2 border-up-accent px-2.5 py-2">
        <span className="line-clamp-2 text-sm font-semibold leading-snug" data-testid="link-preview-title">
          {preview.title}
        </span>
        {preview.description && (
          <span className="line-clamp-3 text-xs leading-snug text-muted-foreground" data-testid="link-preview-description">
            {preview.description}
          </span>
        )}
        <span className="flex items-center gap-1 truncate text-[11px] text-muted-foreground" data-testid="link-preview-site">
          <Link2 className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{shownSite(preview) ? `${shownSite(preview)} · ${previewHost(preview.url)}` : previewHost(preview.url)}</span>
        </span>
      </span>
    </a>
  );
}

type Made = { status: "loading" } | { status: "ready"; preview: LinkPreview } | { status: "none" };

/** Previews made in this page's life, by address: retyping a link does not ask again. */
const made = new Map<string, Made>();
const KEEP = 50;

function remember(url: string, value: Made): void {
  made.delete(url);
  made.set(url, value);
  while (made.size > KEEP) made.delete(made.keys().next().value!);
}

/** How long typing has to pause before the address is looked up. */
export const PREVIEW_DELAY_MS = 600;

/**
 * The preview for the link being typed (up-media MD-5), made by THIS device
 * before the message exists: it asks the edge for the page's title and
 * picture, shrinks the picture to a thumbnail, and hands the result to the
 * send. Off when the member turned previews off, and for a link they
 * dismissed.
 */
export function useComposerLinkPreview(text: string, enabled: boolean): { card: React.ReactNode; take: () => LinkPreview | undefined } {
  const { client } = useSession();
  const { user } = useWorkspace();
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const [dismissed, setDismissed] = React.useState<string | null>(null);
  const on = enabled && readLinkPreviewsPref(user.id);
  const url = React.useMemo(() => (on ? firstWebLink(text) : null), [on, text]);

  React.useEffect(() => {
    if (!url || made.has(url)) return;
    let live = true;
    const timer = setTimeout(() => {
      remember(url, { status: "loading" });
      redraw();
      void (async () => {
        let result: Made = { status: "none" };
        try {
          const { preview: page } = await clientRef.current.links.preview(url);
          if (page) {
            let image: string | undefined;
            if (page.imageUrl) {
              try {
                const got = await clientRef.current.links.image(page.imageUrl);
                // Measured from its header first: a small file can declare a picture too large to open safely.
                if (got.bytes && previewImageDecodable(new Uint8Array(got.bytes))) {
                  const picture = await loadImage(new Blob([got.bytes], { type: got.contentType ?? "image/jpeg" }));
                  image = await makeThumbnail(canvasEncoder(picture, { sx: 0, sy: 0, width: picture.naturalWidth, height: picture.naturalHeight }));
                }
              } catch {
                image = undefined; // A preview without its picture is still a preview.
              }
            }
            // The card is of the address in the text, whatever the site redirected to.
            const preview = validateLinkPreview({ ...page, url, ...(image ? { image } : {}) });
            if (preview) result = { status: "ready", preview };
          }
        } catch {
          result = { status: "none" };
        }
        remember(url, result);
        if (live) redraw();
      })();
    }, PREVIEW_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url]);

  const state = url && url !== dismissed ? made.get(url) : undefined;
  const card =
    state?.status === "ready" ? (
      <div className="flex items-start gap-2 border-b bg-up-row/60 px-3 py-2 wide:px-4" data-testid="composer-link-preview">
        <LinkPreviewCard preview={state.preview} className="mb-0 min-w-0 flex-1" />
        <button
          type="button"
          aria-label="Send without the preview"
          data-testid="composer-link-preview-dismiss"
          onClick={() => setDismissed(url)}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    ) : state?.status === "loading" ? (
      <div className="flex items-center gap-2 border-b bg-up-row/60 px-3 py-1.5 text-xs text-muted-foreground wide:px-4" data-testid="composer-link-preview-loading" role="status">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Getting a preview of the link…
      </div>
    ) : null;

  return {
    card,
    take: () => (state?.status === "ready" ? state.preview : undefined),
  };
}

/** For tests: forget every preview made so far. */
export function __forgetLinkPreviews(): void {
  made.clear();
}

/**
 * Settings: "Link previews". On: this device asks Up's server about a link
 * you type. Off: it never asks, and your messages go without a card. Links
 * can be pressed either way, and cards other people send you still show
 * (they come inside their messages).
 */
export function LinkPreviewsPanel() {
  const { user } = useWorkspace();
  const [on, setOn] = React.useState(() => readLinkPreviewsPref(user.id));
  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid="link-previews-panel">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Link previews</h3>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground" data-testid="link-previews-state">
            {on ? "On" : "Off"}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Off unless you turn it on. When it is on and you type a link, this device asks Up&apos;s server for the page&apos;s title and picture and sends them inside your encrypted
            message. The server keeps no record of the link, and nobody&apos;s device contacts the site. The page is fetched as you type,
            before you send, so a link that works only once can be used up. While off, this device never asks.
          </p>
        </div>
        <Button
          variant={on ? "outline" : "default"}
          size="sm"
          data-testid="link-previews-toggle"
          onClick={() => {
            writeLinkPreviewsPref(user.id, !on);
            setOn(!on);
          }}
        >
          {on ? "Turn off" : "Turn on"}
        </Button>
      </div>
    </section>
  );
}
