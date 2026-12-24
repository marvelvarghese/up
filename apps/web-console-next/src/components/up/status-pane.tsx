"use client";

import { rightToLeft, t } from "@/lib/i18n";
import * as React from "react";
import { Overlay } from "./a11y/overlay";
import Link from "next/link";
import { ArrowLeft, Camera, ChevronUp, Eye, ImagePlus, LockKeyhole, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { STATUS_IMAGE_SIZES, canvasEncoder, encodeToFit, fitWithin, loadImage } from "@/lib/up/image";
import { personName, type Person } from "@/lib/up/people";
import { settingsPath } from "@/lib/up/routes";
import {
  STATUS_CAPTION_MAX,
  STATUS_COLOURS,
  STATUS_IMAGE_MAX_BYTES,
  STATUS_IMAGE_MS,
  STATUS_TEXT_MAX,
  STATUS_TEXT_MS,
  expiresIn,
  firstUnseenIndex,
  statusFontSize,
  statusTimeAgo,
  type StatusAuthor,
  type StatusContent,
  type StatusEntry,
} from "@/lib/up/status";
import { toBase64 } from "@/lib/up/base64";
import { PersonAvatar, StatusRing } from "./avatar";
import { IconButton } from "./chat-list";
import { useStatus, type OpenedStatus } from "./status-provider";
import { StatusAnswerBar } from "./groups/status-answer";
import { StatusPrivacy } from "./groups/status-privacy";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { usePeople, useWorkspace } from "./workspace-context";

type Viewing = { author: string; index: number } | null;
type Composing = "text" | "image" | null;

function usePersonFor(): (userId: string) => Person {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const byId = React.useMemo(() => new Map((people.data?.people ?? []).map((p) => [p.userId, p])), [people.data]);
  return React.useCallback(
    (userId: string) => byId.get(userId) ?? { userId, displayName: null, email: null, role: "viewer", joinedAt: "" },
    [byId],
  );
}

function useNow(ms: number): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/**
 * The Status tab (UP7), like WhatsApp's Updates: "My status" on top, then
 * recent and viewed updates, each author's avatar in a segmented ring. A
 * tap opens the full-screen viewer; the round buttons post a text or a
 * picture.
 */
export function StatusListPane() {
  const { org, user } = useWorkspace();
  const status = useStatus();
  const personFor = usePersonFor();
  const people = usePeople(org.id);
  const now = useNow(30_000);
  const [viewing, setViewing] = React.useState<Viewing>(null);
  const [composing, setComposing] = React.useState<Composing>(null);
  const imageInput = React.useRef<HTMLInputElement>(null);
  const [pickedImage, setPickedImage] = React.useState<File | null>(null);

  const self: Person = { ...personFor(user.id), displayName: user.displayName, email: user.email, photo: user.photo ?? null };
  const board = status.board;
  const mine = board?.mine ?? [];

  const openAuthor = (author: StatusAuthor) => setViewing({ author: author.userId, index: firstUnseenIndex(author.items) });
  const pickImage = () => imageInput.current?.click();

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <Link
          href={settingsPath(org.slug)}
          aria-label={t("common.settings")}
          title={t("common.settings")}
          className="rounded-full outline-none ring-offset-2 ring-offset-up-pane focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PersonAvatar person={self} size="sm" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight" data-testid="status-title">
          {t("status.status")}
        </h1>
        <IconButton label={t("status.textStatus")} data-testid="status-new-text" className="hidden wide:grid" onClick={() => setComposing("text")}>
          <Pencil />
        </IconButton>
        <IconButton label={t("status.photoStatus")} data-testid="status-new-image" className="hidden wide:grid" onClick={pickImage}>
          <ImagePlus />
        </IconButton>
      </header>
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="status-image-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) {
            setPickedImage(file);
            setComposing("image");
          }
        }}
      />

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-24 wide:pb-4" data-testid="status-list">
        <button
          type="button"
          data-testid="my-status"
          onClick={() => (mine.length ? setViewing({ author: user.id, index: mine.length - 1 }) : setComposing("text"))}
          className="flex w-full items-center gap-3 px-4 py-2.5 text-start outline-none hover:bg-up-row focus-visible:bg-up-row"
        >
          {mine.length ? (
            <StatusRing seen={mine.map(() => true)}>
              <PersonAvatar person={self} size="lg" />
            </StatusRing>
          ) : (
            <span className="relative p-[4px]">
              <PersonAvatar person={self} size="lg" />
              <span className="absolute bottom-0.5 end-0.5 grid h-5 w-5 place-items-center rounded-full border-2 border-up-pane bg-up-accent text-up-accent-foreground">
                <Plus className="h-3 w-3" strokeWidth={3} />
              </span>
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-medium leading-5">{t("status.myStatus")}</span>
            <span className="block truncate text-[13px] leading-5 text-muted-foreground" data-testid="my-status-hint">
              {mine.length
                ? t("status.updates", { when: statusTimeAgo(mine[mine.length - 1]!.createdAt, now), count: mine.length })
                : t("status.tapToAddAStatusUpdate")}
            </span>
          </span>
        </button>

        <StatusPrivacy setting={status.audience} people={people.data?.people ?? []} selfId={user.id} onSave={status.setAudience} />

        {!board && !status.error && <p className="px-4 py-6 text-xs text-muted-foreground">{t("common.loading2")}</p>}
        {status.error && !board && (
          <p className="px-4 py-6 text-xs text-destructive" role="alert" data-testid="status-error">
            {t("status.couldntLoadStatus", { error: status.error })}
          </p>
        )}
        {board && (
          <>
            <AuthorSection title={t("status.recentUpdates")} authors={board.recent} personFor={personFor} now={now} onOpen={openAuthor} testid="status-recent" />
            <AuthorSection title={t("status.viewedUpdates")} authors={board.viewed} personFor={personFor} now={now} onOpen={openAuthor} testid="status-viewed" />
            {board.recent.length + board.viewed.length === 0 && (
              <p className="px-6 py-8 text-center text-xs leading-relaxed text-muted-foreground" data-testid="status-empty">
                {t("status.noUpdatesFromOthersYetStatus")}
              </p>
            )}
          </>
        )}
        <p className="flex items-center justify-center gap-1.5 px-6 pt-4 text-center text-[11px] text-muted-foreground">
          <LockKeyhole className="h-3 w-3" aria-hidden /> {t("status.statusUpdatesAreEndToEnd")}
        </p>
      </div>

      {/* Phones: WhatsApp's pair of round buttons, a small pencil over the camera. */}
      <div className="absolute bottom-[calc(env(safe-area-inset-bottom)+6rem)] end-5 flex flex-col items-center gap-3 wide:hidden">
        <button
          type="button"
          aria-label={t("status.textStatus")}
          data-testid="status-fab-text"
          onClick={() => setComposing("text")}
          className="grid h-11 w-11 place-items-center rounded-2xl bg-up-row text-foreground shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Pencil className="h-5 w-5" />
        </button>
        <button
          type="button"
          aria-label={t("status.photoStatus")}
          data-testid="status-fab-image"
          onClick={pickImage}
          className="grid h-14 w-14 place-items-center rounded-2xl bg-up-accent text-up-accent-foreground shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <Camera className="h-6 w-6" />
        </button>
      </div>

      {viewing && board && (
        <StatusViewer
          key={viewing.author}
          authorId={viewing.author}
          entries={viewing.author === user.id ? board.mine : ([...board.recent, ...board.viewed].find((a) => a.userId === viewing.author)?.items ?? [])}
          startIndex={viewing.index}
          person={viewing.author === user.id ? self : personFor(viewing.author)}
          mine={viewing.author === user.id}
          personFor={personFor}
          onClose={() => setViewing(null)}
        />
      )}
      {composing && (
        <StatusComposer
          mode={composing}
          image={composing === "image" ? pickedImage : null}
          onClose={() => {
            setComposing(null);
            setPickedImage(null);
          }}
        />
      )}
    </>
  );
}

function AuthorSection({
  title,
  authors,
  personFor,
  now,
  onOpen,
  testid,
}: {
  title: string;
  authors: StatusAuthor[];
  personFor: (userId: string) => Person;
  now: number;
  onOpen: (author: StatusAuthor) => void;
  testid: string;
}) {
  if (authors.length === 0) return null;
  return (
    <section data-testid={testid}>
      <h2 className="px-4 pb-1 pt-4 text-[13px] font-medium text-muted-foreground">{title}</h2>
      <ul>
        {authors.map((author) => {
          const person = personFor(author.userId);
          return (
            <li key={author.userId}>
              <button
                type="button"
                data-testid="status-author"
                data-user-id={author.userId}
                onClick={() => onOpen(author)}
                className="flex w-full items-center gap-3 px-4 py-2 text-start outline-none hover:bg-up-row focus-visible:bg-up-row"
              >
                <StatusRing seen={author.items.map((item) => item.seen)}>
                  <PersonAvatar person={person} size="lg" />
                </StatusRing>
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="up-line block truncate text-[15px] font-medium leading-5">{personName(person)}</span>
                  <span className="block text-[13px] leading-5 text-muted-foreground">{statusTimeAgo(author.latestAt, now)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The right pane on a wide screen while the Status tab is open. */
export function StatusDetail() {
  return (
    <div className="grid h-full place-items-center px-8 text-center" data-testid="status-detail">
      <div className="max-w-sm">
        <span className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-full bg-up-accent-soft text-up-accent">
          <Camera className="h-7 w-7" aria-hidden />
        </span>
        <p className="text-sm font-medium">{t("status.shareStatusUpdates")}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("status.shareTextAndPhotosThatDisappear")}
        </p>
        <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <LockKeyhole className="h-3.5 w-3.5" aria-hidden /> {t("status.yourStatusUpdatesAreEndTo")}
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The viewer
// ---------------------------------------------------------------------------

function StatusViewer({
  authorId,
  entries,
  startIndex,
  person,
  mine,
  personFor,
  onClose,
}: {
  authorId: string;
  entries: StatusEntry[];
  startIndex: number;
  person: Person;
  mine: boolean;
  personFor: (userId: string) => Person;
  onClose: () => void;
}) {
  const status = useStatus();
  const { toast } = useToast();
  const now = useNow(15_000);
  const [index, setIndex] = React.useState(() => Math.min(startIndex, Math.max(0, entries.length - 1)));
  const [opened, setOpened] = React.useState<OpenedStatus | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [progress, setProgress] = React.useState(0);
  const [held, setHeld] = React.useState(false);
  const [sheet, setSheet] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  // up-groups GR-4: the clock holds while the member writes a reply.
  const [answering, setAnswering] = React.useState(false);
  const press = React.useRef<{ x: number; y: number; at: number } | null>(null);
  const [dragY, setDragY] = React.useState(0);

  const entry = entries[Math.min(index, entries.length - 1)] ?? null;
  const hasKey = Boolean(entry?.record);

  // Nothing left (deleted, expired): close.
  React.useEffect(() => {
    if (entries.length === 0) onClose();
  }, [entries.length, onClose]);

  // Open the item; retried when its key arrives (hasKey flips).
  React.useEffect(() => {
    setOpened(null);
    setFailed(false);
    setProgress(0);
    if (!entry || !hasKey) return;
    let live = true;
    status
      .open(entry.id)
      .then((result) => {
        if (!live) return;
        setOpened(result);
        if (!mine) status.markSeen(entry.id);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // `status` changes with every store event; the item and its key are what matter.
  }, [entry?.id, hasKey]);

  const next = React.useCallback(() => {
    if (index + 1 < entries.length) setIndex(index + 1);
    else onClose();
  }, [index, entries.length, onClose]);
  const previous = () => setIndex((i) => Math.max(0, i - 1));

  // The clock: runs while the item is open and not held.
  const paused = held || sheet || deleting || answering || (!opened && !failed && hasKey);
  const duration = opened?.content.type === "image" ? STATUS_IMAGE_MS : STATUS_TEXT_MS;
  React.useEffect(() => {
    if (paused) return;
    let frame = 0;
    let last = performance.now();
    const step = (t: number) => {
      const dt = t - last;
      last = t;
      setProgress((p) => {
        const value = p + dt / duration;
        return value >= 1 ? 1 : value;
      });
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [paused, duration, index]);
  React.useEffect(() => {
    if (progress >= 1) next();
  }, [progress, next]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === (rightToLeft() ? "ArrowLeft" : "ArrowRight")) next();
      if (event.key === (rightToLeft() ? "ArrowRight" : "ArrowLeft")) previous();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, onClose]);

  if (!entry) return null;
  const record = status.record(entry.id);
  const viewers = mine ? (record?.viewers ?? []) : [];
  const content = opened?.content ?? null;

  const remove = async () => {
    setDeleting(true);
    try {
      await status.remove(entry.id);
      if (entries.length <= 1) onClose();
      else setIndex((i) => Math.min(i, entries.length - 2));
    } catch (error) {
      toast({ kind: "error", title: t("status.couldntDeleteIt"), description: error instanceof Error ? error.message : String(error) });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Overlay
      label={t("status.sStatus", { name: personName(person) })}
      onClose={onClose}
      data-testid="status-viewer"
      data-status-id={entry.id}
      data-author={authorId}
      className="fixed inset-0 z-50 flex select-none flex-col bg-black text-white transition-colors"
      style={{
        transform: dragY ? `translateY(${dragY}px)` : undefined,
        opacity: dragY ? Math.max(0.4, 1 - dragY / 400) : 1,
        // A text update fills the whole screen with its colour, as on WhatsApp.
        ...(content?.type === "text" ? { backgroundColor: content.background } : {}),
      }}
    >
      <div className="mx-auto flex h-full w-full max-w-[520px] flex-col">
        {/* Progress bars, one per item. */}
        <div className="flex gap-1 px-2 pt-[calc(env(safe-area-inset-top)+0.5rem)]" data-testid="status-progress">
          {entries.map((item, i) => (
            <div key={item.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/30">
              <div className="h-full bg-white" style={{ width: `${(i < index ? 1 : i === index ? progress : 0) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 px-3 py-2">
          <button type="button" aria-label={t("common.back")} className="grid h-11 w-11 place-items-center rounded-full wide:h-9 wide:w-9 hover:bg-white/10 wide:hidden" onClick={onClose}>
            <ArrowLeft className="h-5 w-5" />
          </button>
          <PersonAvatar person={person} size="sm" className="h-9 w-9" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" data-testid="status-viewer-name">
              {mine ? t("status.myStatus") : personName(person)}
            </div>
            <div className="text-xs text-white/70">
              {statusTimeAgo(entry.createdAt, now)}
              {mine && <span data-testid="status-expiry"> · {expiresIn(entry.expiresAt, now)}</span>}
            </div>
          </div>
          {mine && (
            <button
              type="button"
              aria-label={t("status.deleteThisUpdate")}
              data-testid="status-delete"
              disabled={deleting}
              className="grid h-11 w-11 place-items-center rounded-full wide:h-9 wide:w-9 hover:bg-white/10 disabled:opacity-50"
              onClick={() => void remove()}
            >
              <Trash2 className="h-5 w-5" />
            </button>
          )}
          <button type="button" aria-label={t("common.close")} data-testid="status-close" className="grid h-11 w-11 place-items-center rounded-full wide:h-9 wide:w-9 hover:bg-white/10" onClick={onClose}>
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* The item. Tap left/right to move, hold to pause, swipe down to close. */}
        <div
          className="relative min-h-0 flex-1 touch-none"
          data-testid="status-stage"
          onPointerDown={(event) => {
            press.current = { x: event.clientX, y: event.clientY, at: performance.now() };
            setHeld(true);
          }}
          onPointerMove={(event) => {
            if (!press.current) return;
            const dy = event.clientY - press.current.y;
            setDragY(dy > 0 ? dy : 0);
          }}
          onPointerUp={(event) => {
            const start = press.current;
            press.current = null;
            setHeld(false);
            const dy = dragY;
            setDragY(0);
            if (!start) return;
            if (dy > 90) return onClose();
            if (performance.now() - start.at > 300 || Math.abs(event.clientX - start.x) > 12) return;
            const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
            const fromStart = rightToLeft() ? rect.right - event.clientX : event.clientX - rect.left;
            if (fromStart < rect.width / 3) previous();
            else next();
          }}
          onPointerCancel={() => {
            press.current = null;
            setHeld(false);
            setDragY(0);
          }}
        >
          {!hasKey ? (
            <div className="grid h-full place-items-center px-8 text-center" data-testid="status-waiting">
              <div>
                <LockKeyhole className="mx-auto mb-3 h-8 w-8 text-white/60" aria-hidden />
                <p className="text-sm font-medium">{t("status.waitingForThisUpdate")}</p>
                <p className="mt-1 text-xs text-white/60">{t("status.itsKeyHasntReachedThisDevice")}</p>
              </div>
            </div>
          ) : failed ? (
            <div className="grid h-full place-items-center px-8 text-center text-sm text-white/70" data-testid="status-failed">
              {t("status.thisUpdateCouldntBeOpened")}
            </div>
          ) : !content ? (
            <div className="grid h-full place-items-center text-xs text-white/60">{t("status.opening")}</div>
          ) : content.type === "text" ? (
            <div className="grid h-full place-items-center px-8 text-center" data-testid="status-text">
              <p dir="auto" className="whitespace-pre-wrap break-words font-medium leading-snug" style={{ fontSize: statusFontSize(content.text) }}>
                {content.text}
              </p>
            </div>
          ) : (
            <div className="relative grid h-full place-items-center" data-testid="status-image">
              {opened?.imageUrl && <img src={opened.imageUrl} alt="" draggable={false} className="max-h-full max-w-full object-contain" />}
              {content.caption && (
                <p className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-5 pb-5 pt-10 text-center text-[15px]" data-testid="status-caption">
                  {content.caption}
                </p>
              )}
            </div>
          )}
        </div>

        {!mine && hasKey && !failed && (
          <StatusAnswerBar
            authorUserId={authorId}
            authorName={personName(person)}
            statusId={entry.id}
            content={content}
            onActive={setAnswering}
            onSent={(kind) => toast({ kind: "success", title: kind === "reaction" ? GROUP_STRINGS.statusReply.sentReaction : GROUP_STRINGS.statusReply.sentReply })}
          />
        )}

        {mine && (
          <div className="pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2 text-center">
            <button
              type="button"
              data-testid="status-viewers"
              onClick={() => setSheet((open) => !open)}
              className="inline-flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-xs text-white/85 hover:bg-white/10"
            >
              <ChevronUp className="h-4 w-4" aria-hidden />
              <span className="inline-flex items-center gap-1.5">
                <Eye className="h-4 w-4" aria-hidden /> {t("status.viewedBy", { count: viewers.length })}
              </span>
            </button>
          </div>
        )}
      </div>

      {sheet && mine && (
        <div className="absolute inset-x-0 bottom-0 z-10 mx-auto max-h-[60%] w-full max-w-[520px] overflow-y-auto rounded-t-2xl bg-up-pane pb-[env(safe-area-inset-bottom)] text-foreground shadow-2xl" data-testid="status-viewers-sheet">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <span className="text-sm font-semibold">{t("status.viewedBy", { count: viewers.length })}</span>
            <button type="button" aria-label={t("common.close")} className="grid h-8 w-8 place-items-center rounded-full hover:bg-up-row" onClick={() => setSheet(false)}>
              <X className="h-4 w-4" />
            </button>
          </div>
          {viewers.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">{t("status.noViewsYet")}</p>
          ) : (
            <ul>
              {viewers.map((viewer) => {
                const p = personFor(viewer.userId);
                return (
                  <li key={viewer.userId} className="flex items-center gap-3 px-4 py-2.5" data-testid="status-viewer-row">
                    <PersonAvatar person={p} />
                    <span className="min-w-0 flex-1">
                      <span dir="auto" className="up-line block truncate text-sm font-medium">{personName(p)}</span>
                      <span className="block text-xs text-muted-foreground">{statusTimeAgo(viewer.at, now)}</span>
                    </span>
                    {viewer.reaction && (
                      <span className="text-xl" role="img" aria-label={GROUP_STRINGS.statusReply.reacted(viewer.reaction)} data-testid="status-viewer-reaction">
                        {viewer.reaction}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Overlay>
  );
}

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

async function imageContent(file: File, caption: string): Promise<StatusContent> {
  const image = await loadImage(file);
  const encoded = await encodeToFit(canvasEncoder(image, { sx: 0, sy: 0, width: image.naturalWidth, height: image.naturalHeight }), {
    maxBytes: STATUS_IMAGE_MAX_BYTES,
    sizes: STATUS_IMAGE_SIZES,
  });
  const dimensions = fitWithin(image.naturalWidth, image.naturalHeight, encoded.size);
  const trimmed = caption.trim();
  return {
    type: "image",
    mime: encoded.type,
    data: toBase64(new Uint8Array(await encoded.blob.arrayBuffer())),
    width: dimensions.width,
    height: dimensions.height,
    ...(trimmed ? { caption: trimmed.slice(0, STATUS_CAPTION_MAX) } : {}),
  };
}

function StatusComposer({ mode, image, onClose }: { mode: "text" | "image"; image: File | null; onClose: () => void }) {
  const status = useStatus();
  const { toast } = useToast();
  const [text, setText] = React.useState("");
  const [colour, setColour] = React.useState<string>(STATUS_COLOURS[0]);
  const [caption, setCaption] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  const canSend = mode === "text" ? text.trim().length > 0 : image !== null;

  const send = async () => {
    if (!canSend || busy) return;
    setBusy(true);
    try {
      const content: StatusContent =
        mode === "text" ? { type: "text", text: text.trim(), background: colour } : await imageContent(image!, caption);
      await status.post(content);
      onClose();
    } catch (error) {
      toast({ kind: "error", title: t("status.couldntPostYourStatus"), description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay
      label={mode === "text" ? t("status.textStatus") : t("status.photoStatus")}
      onClose={onClose}
      data-testid="status-composer"
      className="fixed inset-0 z-50 flex flex-col text-white"
      style={{ backgroundColor: mode === "text" ? colour : "#000" }}
    >
      <div className="flex items-center gap-2 px-3 pt-[calc(env(safe-area-inset-top)+0.5rem)]">
        <button type="button" aria-label={t("common.close")} className="grid h-11 w-11 place-items-center rounded-full wide:h-10 wide:w-10 hover:bg-white/15" onClick={onClose}>
          <X className="h-6 w-6" />
        </button>
        <div className="flex-1" />
        {mode === "text" && (
          <div className="flex gap-1.5" role="radiogroup" aria-label={t("status.backgroundColour")} data-testid="status-colours">
            {STATUS_COLOURS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={colour === c}
                aria-label={t("status.colour", { colour: c })}
                onClick={() => setColour(c)}
                className={cn("h-7 w-7 rounded-full border-2", colour === c ? "border-white" : "border-white/30")}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        )}
      </div>

      {mode === "text" ? (
        <div className="grid flex-1 place-items-center px-6">
          <textarea
            autoFocus
            value={text}
            dir={text ? "auto" : undefined}
            maxLength={STATUS_TEXT_MAX}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("status.typeAStatus")}
            aria-label={t("status.statusText")}
            data-testid="status-text-input"
            rows={4}
            className="w-full max-w-xl resize-none bg-transparent text-center font-medium leading-snug text-white outline-none placeholder:text-white/60"
            style={{ fontSize: statusFontSize(text || "Type a status") }}
          />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center p-4">
          {preview && <img src={preview} alt="" className="max-h-full max-w-full object-contain" />}
        </div>
      )}

      <div className="flex items-center gap-2 px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2">
        {mode === "image" ? (
          <input
            value={caption}
            maxLength={STATUS_CAPTION_MAX}
            onChange={(event) => setCaption(event.target.value)}
            placeholder={t("status.addACaption")}
            aria-label={t("common.caption")}
            data-testid="status-caption-input"
            className="h-11 min-w-0 flex-1 rounded-full bg-white/15 px-4 text-[15px] text-white outline-none placeholder:text-white/60"
          />
        ) : (
          <p className="flex-1 text-xs text-white/75">
            <LockKeyhole className="me-1 inline h-3 w-3" aria-hidden />
            {t("status.endToEndEncryptedDisappearsAfter")}
          </p>
        )}
        <Button
          size="icon"
          aria-label={t("status.postStatus")}
          data-testid="status-send"
          disabled={!canSend}
          loading={busy}
          onClick={() => void send()}
          className="h-12 w-12 shrink-0 rounded-full bg-up-accent text-up-accent-foreground hover:bg-up-accent/90"
        >
          <Send className="h-5 w-5" />
        </Button>
      </div>
    </Overlay>
  );
}
