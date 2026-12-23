"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Crop, FileText, Film, Loader2, Plus, RotateCw, SendHorizontal, Trash2, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { ATTACHMENT_MAX_BYTES, formatBytes, formatDuration } from "@/lib/up/attachments";
import {
  FULL_CROP,
  NO_EDITS,
  canvasBlob,
  dragCrop,
  drawEdited,
  editGeometry,
  isFullCrop,
  rotateClockwise,
  rotateCropClockwise,
  type CropHandle,
  type CropRect,
  type PhotoEdits,
} from "@/lib/up/media/photo";
import { dragHasFiles, droppedFiles, pastedFiles } from "@/lib/up/media/incoming";
import { MAX_PICKED, inspectPicked, markAlbum, prepareItem, type AttachInput, type PickedItem } from "@/lib/up/media/prepare";

/** One thing to send, with the caption written under it. */
export interface PreparedSend {
  input: AttachInput;
  caption?: string;
}

interface ItemState {
  edits: PhotoEdits;
  sendAsFile: boolean;
  caption: string;
}

const FRESH: ItemState = { edits: NO_EDITS, sendAsFile: false, caption: "" };

/** The edited picture as an object URL, redrawn when the edits change. Null while drawing or for a non-photo. */
function useEditedUrl(item: PickedItem | undefined, edits: PhotoEdits, maxSide: number): string | null {
  const [url, setUrl] = React.useState<string | null>(null);
  const image = item?.type === "photo" ? item.image : undefined;
  const width = item?.width ?? 0;
  const height = item?.height ?? 0;
  const { rotation, crop } = edits;
  React.useEffect(() => {
    if (!image) {
      setUrl(null);
      return;
    }
    let live = true;
    let made: string | null = null;
    canvasBlob(drawEdited(image, width, height, { rotation, crop }, maxSide), "image/jpeg", 0.8).then(
      (blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => live && setUrl(null),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [image, width, height, rotation, crop, maxSide]);
  return url;
}

/** An object URL for the file as picked (a GIF plays from it). */
function useFileUrl(file: File | undefined): string | null {
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url;
}

/** The largest box of `aspect` (width / height) that fits inside the element. */
function useFit(aspect: number): { ref: React.RefObject<HTMLDivElement | null>; size: { width: number; height: number } | null } {
  const ref = React.useRef<HTMLDivElement>(null);
  const [box, setBox] = React.useState<{ width: number; height: number } | null>(null);
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setBox({ width: node.clientWidth, height: node.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const size = React.useMemo(() => {
    if (!box || box.width < 1 || box.height < 1 || !(aspect > 0)) return null;
    const width = Math.min(box.width, box.height * aspect);
    return { width: Math.floor(width), height: Math.floor(width / aspect) };
  }, [box, aspect]);
  return { ref, size };
}

const toolButton =
  "grid h-11 w-11 shrink-0 place-items-center rounded-full text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

/**
 * "See it before you send it" (up-media MD-1): what was picked, one at a
 * time on a dark stage, with a caption for each, remove, and for photos
 * rotate, crop and "send as a file". Nothing is sealed or sent until Send.
 */
export function SendPreview({
  files,
  initialCaption = "",
  recipient,
  onSend,
  onClose,
}: {
  /** What was picked. More can be added here; the list is read once, when the preview opens. */
  files: readonly File[];
  /** The text already typed in the composer: the first item's caption. */
  initialCaption?: string;
  /** Who it goes to, for the title. */
  recipient?: string;
  onSend: (items: PreparedSend[]) => Promise<void>;
  onClose: () => void;
}) {
  const [items, setItems] = React.useState<PickedItem[]>([]);
  const [states, setStates] = React.useState<Record<string, ItemState>>({});
  const [current, setCurrent] = React.useState<string | null>(null);
  const [reading, setReading] = React.useState(0);
  const [leftOut, setLeftOut] = React.useState<string[]>([]);
  const [cropping, setCropping] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const addInput = React.useRef<HTMLInputElement>(null);
  const captionField = React.useRef<HTMLTextAreaElement>(null);
  const count = React.useRef(0);
  const captionGiven = React.useRef(false);

  const add = React.useCallback(
    async (picked: readonly File[]) => {
      const room = Math.max(0, MAX_PICKED - count.current);
      const taken = picked.slice(0, room);
      count.current += taken.length;
      if (picked.length > taken.length) setLeftOut((list) => [...list, t("sendPreview.upToAtATimeLeft", { max: MAX_PICKED, count: picked.length - taken.length })]);
      if (taken.length === 0) return;
      setReading((n) => n + taken.length);
      for (const file of taken) {
        try {
          const item = await inspectPicked(file);
          const caption = captionGiven.current ? "" : initialCaption;
          captionGiven.current = true;
          setItems((list) => [...list, item]);
          setStates((map) => ({ ...map, [item.key]: { ...FRESH, caption } }));
          setCurrent((key) => key ?? item.key);
        } catch (cause) {
          count.current -= 1;
          const reason = cause instanceof Error ? cause.message : t("sendPreview.itCouldNotBeRead");
          setLeftOut((list) => [...list, `${file.name || t("sendPreview.aFile")}: ${reason}`]);
        } finally {
          setReading((n) => n - 1);
        }
      }
    },
    [initialCaption],
  );

  // Read what the preview was opened with, once.
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void add(files);
  }, [add, files]);

  const item = items.find((candidate) => candidate.key === current) ?? items[0];
  const state = (item && states[item.key]) || FRESH;
  const index = item ? items.indexOf(item) : -1;
  const patch = (next: Partial<ItemState>) => {
    if (item) setStates((map) => ({ ...map, [item.key]: { ...(map[item.key] ?? FRESH), ...next } }));
  };

  const remove = (key: string) => {
    const at = items.findIndex((candidate) => candidate.key === key);
    const rest = items.filter((candidate) => candidate.key !== key);
    count.current = Math.max(0, count.current - 1);
    setItems(rest);
    setCropping(false);
    if (rest.length === 0 && reading === 0) return onClose();
    if (current === key) setCurrent(rest[Math.min(at, rest.length - 1)]?.key ?? null);
  };

  const send = async () => {
    if (busy || items.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const inputs: AttachInput[] = [];
      for (const picked of items) {
        const own = states[picked.key] ?? FRESH;
        inputs.push(await prepareItem(picked, { edits: own.edits, sendAsFile: own.sendAsFile }));
      }
      const marked = markAlbum(inputs);
      await onSend(
        marked.map((input, i) => {
          const caption = (states[items[i]!.key]?.caption ?? "").trim();
          return { input, ...(caption ? { caption } : {}) };
        }),
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("sendPreview.thatCouldNotBeSent"));
      setBusy(false);
    }
  };

  const isPhoto = item?.type === "photo" && !state.sendAsFile;
  const title = !item
    ? t("sendPreview.preview")
    : items.length > 1
      ? t("sendPreview.of", { number: index + 1, count: items.length })
      : item.type === "video"
        ? t("common.video")
        : item.type === "file" || state.sendAsFile
          ? t("common.file")
          : t("common.photo");

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-testid="send-preview"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            captionField.current?.focus();
          }}
          // More can be pasted or dropped while the preview is open (MD-2).
          onPaste={(event) => {
            const more = busy ? [] : pastedFiles(event.clipboardData);
            if (more.length === 0) return;
            event.preventDefault();
            void add(more);
          }}
          onDragOver={(event) => {
            if (dragHasFiles(event.dataTransfer)) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!dragHasFiles(event.dataTransfer)) return;
            event.preventDefault();
            if (!busy) void add(droppedFiles(event.dataTransfer));
          }}
          className="fixed inset-0 z-50 flex flex-col bg-neutral-950 text-white outline-none wide:inset-auto wide:left-1/2 wide:top-1/2 wide:h-[min(88vh,46rem)] wide:w-[min(92vw,56rem)] wide:-translate-x-1/2 wide:-translate-y-1/2 wide:overflow-hidden wide:rounded-2xl wide:shadow-2xl"
        >
          <header className="flex h-14 shrink-0 items-center gap-1 px-2 pt-[env(safe-area-inset-top)]">
            <DialogPrimitive.Close className={toolButton} aria-label={t("common.close")} data-testid="preview-close" disabled={busy}>
              <X className="h-5 w-5" />
            </DialogPrimitive.Close>
            <DialogPrimitive.Title className="min-w-0 flex-1 truncate px-1 text-sm font-medium" data-testid="preview-title">
              {title}
              {recipient ? <span className="font-normal text-white/60"> · {t("sendPreview.to", { name: recipient })}</span> : null}
            </DialogPrimitive.Title>
            {item && !cropping && (
              <>
                {isPhoto && (
                  <>
                    <button
                      type="button"
                      className={toolButton}
                      aria-label={t("sendPreview.rotate")}
                      data-testid="preview-rotate"
                      disabled={busy}
                      onClick={() =>
                        patch({
                          edits: {
                            rotation: rotateClockwise(state.edits.rotation),
                            crop: state.edits.crop ? rotateCropClockwise(state.edits.crop) : null,
                          },
                        })
                      }
                    >
                      <RotateCw className="h-5 w-5" />
                    </button>
                    <button type="button" className={toolButton} aria-label={t("sendPreview.crop")} data-testid="preview-crop" disabled={busy} onClick={() => setCropping(true)}>
                      <Crop className="h-5 w-5" />
                    </button>
                  </>
                )}
                <button type="button" className={toolButton} aria-label={t("common.remove")} data-testid="preview-remove" disabled={busy} onClick={() => remove(item.key)}>
                  <Trash2 className="h-5 w-5" />
                </button>
              </>
            )}
          </header>

          {item && cropping && isPhoto ? (
            <CropEditor
              item={item}
              edits={state.edits}
              onCancel={() => setCropping(false)}
              onDone={(crop) => {
                patch({ edits: { ...state.edits, crop } });
                setCropping(false);
              }}
            />
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col px-3 pb-2">
                {item ? <Stage item={item} state={state} /> : <StageLoading reading={reading > 0} />}
              </div>

              {leftOut.length > 0 && (
                <ul className="shrink-0 px-4 pb-2 text-xs text-amber-300" role="status" data-testid="preview-left-out">
                  {leftOut.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              )}

              {item && item.type === "photo" && (
                <label className="flex shrink-0 items-center gap-3 px-4 pb-2 text-sm">
                  <Switch
                    checked={state.sendAsFile}
                    onCheckedChange={(sendAsFile) => patch({ sendAsFile })}
                    disabled={busy}
                    aria-label={t("sendPreview.sendAsAFile")}
                    data-testid="preview-as-file"
                  />
                  <span className="min-w-0">
                    <span className="block">{t("sendPreview.sendAsAFile")}</span>
                    <span className="block text-xs text-white/60">
                      {state.sendAsFile
                        ? t("sendPreview.exactlyAsItIsFullSize", { size: formatBytes(item.file.size) })
                        : t("sendPreview.offSentSmallerWithoutTheLocation")}
                    </span>
                  </span>
                </label>
              )}

              <div className="flex shrink-0 items-center gap-2 overflow-x-auto px-3 pb-2" data-testid="preview-strip">
                {items.map((candidate, i) => (
                  <StripThumb
                    key={candidate.key}
                    item={candidate}
                    state={states[candidate.key] ?? FRESH}
                    selected={candidate.key === item?.key}
                    label={t("sendPreview.itemOf", { number: i + 1, count: items.length })}
                    onSelect={() => setCurrent(candidate.key)}
                  />
                ))}
                {reading > 0 && (
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-white/10" aria-label={t("sendPreview.reading")}>
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </span>
                )}
                {count.current < MAX_PICKED && (
                  <>
                    <input
                      ref={addInput}
                      type="file"
                      multiple
                      className="hidden"
                      data-testid="preview-add-input"
                      onChange={(event) => {
                        const more = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        void add(more);
                      }}
                    />
                    <button
                      type="button"
                      aria-label={t("sendPreview.addMore")}
                      data-testid="preview-add"
                      disabled={busy}
                      onClick={() => addInput.current?.click()}
                      className="grid h-14 w-14 shrink-0 place-items-center rounded-lg border border-dashed border-white/30 text-white/80 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </>
                )}
              </div>

              {error && (
                <p role="alert" className="shrink-0 px-4 pb-2 text-xs text-red-300" data-testid="preview-error">
                  {error}
                </p>
              )}

              <footer className="flex shrink-0 items-end gap-2 px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-1">
                <textarea
                  ref={captionField}
                  rows={1}
                  value={state.caption}
                  dir={state.caption ? "auto" : undefined}
                  disabled={!item || busy}
                  onChange={(event) => patch({ caption: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(min-width: 641px)").matches) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={t("sendPreview.addACaption")}
                  aria-label={t("common.caption")}
                  data-testid="preview-caption"
                  maxLength={4000}
                  className="max-h-[120px] min-h-11 flex-1 resize-none rounded-[1.375rem] border border-transparent bg-white/10 px-4 py-3 text-[16px] leading-5 text-white outline-none placeholder:text-white/50 focus-visible:border-white/60 disabled:opacity-60 wide:text-[14.5px]"
                />
                <button
                  type="button"
                  aria-label={items.length > 1 ? t("sendPreview.send", { count: items.length }) : t("common.send")}
                  data-testid="preview-send"
                  disabled={items.length === 0 || busy || reading > 0}
                  onClick={() => void send()}
                  className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none transition-transform focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-950 active:scale-95 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <SendHorizontal className="h-5 w-5" />}
                  {items.length > 1 && !busy && (
                    <span
                      className="absolute -end-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-[11px] font-semibold leading-none text-neutral-900"
                      data-testid="preview-count"
                      aria-hidden
                    >
                      {items.length}
                    </span>
                  )}
                </button>
              </footer>
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function StageLoading({ reading }: { reading: boolean }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center text-sm text-white/60" data-testid="preview-empty">
      {reading ? <Loader2 className="h-6 w-6 animate-spin" aria-label={t("sendPreview.reading")} /> : t("sendPreview.nothingToSend")}
    </div>
  );
}

/** The current item, as large as the stage allows. */
function Stage({ item, state }: { item: PickedItem; state: ItemState }) {
  const photo = item.type === "photo" && !state.sendAsFile;
  const geometry = React.useMemo(
    () => (item.width && item.height ? editGeometry(item.width, item.height, photo ? state.edits : NO_EDITS, 1280) : null),
    [item.width, item.height, photo, state.edits],
  );
  const edited = useEditedUrl(photo ? item : undefined, state.edits, 1280);
  const original = useFileUrl(item.type !== "file" && !photo ? item.file : undefined);
  const { ref, size } = useFit(geometry ? geometry.width / geometry.height : 16 / 9);
  const url = photo ? edited : original;

  if (item.type === "video") {
    return (
      <>
        <div ref={ref} className="grid min-h-0 flex-1 place-items-center overflow-hidden">
          {size && url ? (
            <video
              src={url}
              {...(item.posterUrl ? { poster: item.posterUrl } : {})}
              controls
              playsInline
              preload="metadata"
              style={size}
              className="rounded-md bg-black object-contain"
              data-testid="preview-video"
              aria-label={item.file.name || t("common.video")}
            />
          ) : (
            <Loader2 className="h-6 w-6 animate-spin text-white/60" aria-label={t("common.loading")} />
          )}
        </div>
        <p className="shrink-0 pt-2 text-center text-xs text-white/70" data-testid="preview-video-size">
          {item.durationMs ? `${formatDuration(item.durationMs)} · ` : ""}
          {t("sendPreview.videoSize", { size: formatBytes(item.file.size), max: formatBytes(ATTACHMENT_MAX_BYTES) })}
          {!item.poster && ` ${t("sendPreview.noFirstFrame")}`}
        </p>
      </>
    );
  }
  if (item.type === "file") {
    return (
      <div className="grid min-h-0 flex-1 place-items-center" data-testid="preview-file">
        <div className="flex max-w-full flex-col items-center gap-2 px-6 text-center">
          <FileText className="h-14 w-14 text-white/70" aria-hidden />
          <p className="max-w-full break-words text-sm font-medium [overflow-wrap:anywhere]">{item.file.name || t("common.file")}</p>
          <p className="text-xs text-white/60">{formatBytes(item.file.size)}</p>
        </div>
      </div>
    );
  }
  return (
    <div ref={ref} className="grid min-h-0 flex-1 place-items-center overflow-hidden">
      {size && url ? (
        <img
          src={url}
          alt={item.file.name || t("common.photo")}
          style={size}
          className="rounded-md object-contain"
          data-testid="preview-image"
          data-rotation={state.edits.rotation}
          data-cropped={isFullCrop(state.edits.crop) ? "false" : "true"}
        />
      ) : (
        <Loader2 className="h-6 w-6 animate-spin text-white/60" aria-label={t("common.loading")} />
      )}
    </div>
  );
}

function StripThumb({
  item,
  state,
  selected,
  label,
  onSelect,
}: {
  item: PickedItem;
  state: ItemState;
  selected: boolean;
  label: string;
  onSelect: () => void;
}) {
  const photo = item.type === "photo" && !state.sendAsFile;
  const edited = useEditedUrl(photo ? item : undefined, state.edits, 160);
  const original = useFileUrl(item.type === "animation" || (item.type === "photo" && !photo) ? item.file : undefined);
  const url = item.type === "video" ? (item.posterUrl ?? null) : photo ? edited : original;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={label}
      aria-current={selected ? "true" : undefined}
      data-testid="preview-thumb"
      className={cn(
        "relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-white/10 outline-none focus-visible:ring-2 focus-visible:ring-white",
        selected ? "ring-2 ring-up-accent" : "opacity-70 hover:opacity-100",
      )}
    >
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : item.type === "video" ? (
        <Film className="h-6 w-6 text-white/70" aria-hidden />
      ) : (
        <FileText className="h-6 w-6 text-white/70" aria-hidden />
      )}
      {item.type === "video" && url && (
        <span className="absolute bottom-0.5 start-0.5 rounded bg-black/60 p-0.5 text-white" aria-hidden>
          <Film className="h-3 w-3" />
        </span>
      )}
    </button>
  );
}

const HANDLES: { handle: Exclude<CropHandle, "move">; label: string; position: string }[] = [
  { handle: "nw", get label() { return t("sendPreview.topLeftCorner"); }, position: "-left-5 -top-5 cursor-nwse-resize" },
  { handle: "ne", get label() { return t("sendPreview.topRightCorner"); }, position: "-right-5 -top-5 cursor-nesw-resize" },
  { handle: "sw", get label() { return t("sendPreview.bottomLeftCorner"); }, position: "-bottom-5 -left-5 cursor-nesw-resize" },
  { handle: "se", get label() { return t("sendPreview.bottomRightCorner"); }, position: "-bottom-5 -right-5 cursor-nwse-resize" },
];

const KEY_STEP = 0.02;

/**
 * Crop: the whole (rotated) picture with a frame on it. Drag a corner to
 * resize the frame, drag inside it to move it; the arrow keys do the same for
 * the focused corner or the frame.
 */
function CropEditor({
  item,
  edits,
  onDone,
  onCancel,
}: {
  item: PickedItem;
  edits: PhotoEdits;
  onDone: (crop: CropRect | null) => void;
  onCancel: () => void;
}) {
  const whole = React.useMemo<PhotoEdits>(() => ({ rotation: edits.rotation, crop: null }), [edits.rotation]);
  const url = useEditedUrl(item, whole, 1280);
  const geometry = editGeometry(item.width ?? 1, item.height ?? 1, whole, 1280);
  const { ref, size } = useFit(geometry.width / geometry.height);
  const [rect, setRect] = React.useState<CropRect>(edits.crop ?? FULL_CROP);
  const drag = React.useRef<{ id: number; handle: CropHandle; x: number; y: number; start: CropRect } | null>(null);

  const begin = (handle: CropHandle) => (event: React.PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: event.pointerId, handle, x: event.clientX, y: event.clientY, start: rect };
  };
  const move = (event: React.PointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active || active.id !== event.pointerId || !size) return;
    setRect(dragCrop(active.start, active.handle, (event.clientX - active.x) / size.width, (event.clientY - active.y) / size.height));
  };
  const end = (event: React.PointerEvent<HTMLElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const keys = (handle: CropHandle) => (event: React.KeyboardEvent) => {
    const step = { ArrowLeft: [-KEY_STEP, 0], ArrowRight: [KEY_STEP, 0], ArrowUp: [0, -KEY_STEP], ArrowDown: [0, KEY_STEP] }[event.key];
    if (!step) return;
    event.preventDefault();
    setRect((value) => dragCrop(value, handle, step[0]!, step[1]!));
  };
  const pointer = { onPointerMove: move, onPointerUp: end, onPointerCancel: end };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col p-6" data-testid="crop-stage">
        <div ref={ref} className="grid min-h-0 flex-1 place-items-center">
        {size && url ? (
          <div className="relative touch-none select-none" style={size}>
            <img src={url} alt="" className="h-full w-full rounded-sm" draggable={false} />
            <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm">
              <div
                className="absolute shadow-[0_0_0_9999px_rgba(0,0,0,0.6)]"
                style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
              />
            </div>
            <div
              role="group"
              aria-label={t("sendPreview.cropFrame")}
              tabIndex={0}
              data-testid="crop-frame"
              data-rect={`${rect.x.toFixed(3)},${rect.y.toFixed(3)},${rect.width.toFixed(3)},${rect.height.toFixed(3)}`}
              className="absolute cursor-move border-2 border-white outline-none focus-visible:ring-2 focus-visible:ring-up-accent"
              style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
              onPointerDown={begin("move")}
              onKeyDown={keys("move")}
              {...pointer}
            >
              {HANDLES.map(({ handle, label, position }) => (
                <button
                  key={handle}
                  type="button"
                  aria-label={label}
                  data-testid={`crop-handle-${handle}`}
                  className={cn("absolute grid h-10 w-10 place-items-center outline-none focus-visible:ring-2 focus-visible:ring-up-accent", position)}
                  onPointerDown={begin(handle)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    keys(handle)(event);
                  }}
                  {...pointer}
                >
                  <span className="h-3.5 w-3.5 rounded-full border-2 border-neutral-900 bg-white" aria-hidden />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Loader2 className="h-6 w-6 animate-spin text-white/60" aria-label={t("common.loading")} />
        )}
        </div>
      </div>
      <footer className="flex shrink-0 items-center gap-2 px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-1">
        <button type="button" onClick={onCancel} data-testid="crop-cancel" className="h-11 rounded-full px-4 text-sm text-white/80 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white">
          {t("common.cancel")}
        </button>
        <button
          type="button"
          onClick={() => setRect(FULL_CROP)}
          data-testid="crop-reset"
          disabled={isFullCrop(rect)}
          className="h-11 rounded-full px-4 text-sm text-white/80 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
        >
          {t("sendPreview.reset")}
        </button>
        <button
          type="button"
          onClick={() => onDone(isFullCrop(rect) ? null : rect)}
          data-testid="crop-apply"
          className="ms-auto h-11 rounded-full bg-up-accent px-5 text-sm font-medium text-up-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          {t("common.done")}
        </button>
      </footer>
    </>
  );
}
