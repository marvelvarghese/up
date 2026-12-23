"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  MAX_ZOOM,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_SIZES,
  canvasEncoder,
  clampCrop,
  cropScale,
  cropSource,
  encodeToFit,
  loadImage,
  type CropState,
  type Encoded,
} from "@/lib/up/image";

const VIEWPORT = 280;

/**
 * The profile photo cropper (UP7): the picked picture under a round window
 * on a square; drag to move it, the slider or the wheel to zoom. "Done"
 * encodes the square as WebP (JPEG where the browser cannot) of at most
 * 64 KiB, stepping quality and size down until it fits.
 */
export function PhotoCropDialog({
  file,
  onCancel,
  onDone,
  maxBytes = PROFILE_PHOTO_MAX_BYTES,
  sizes = PROFILE_PHOTO_SIZES,
  title = t("photoCrop.cropYourPhoto"),
  description = t("photoCrop.dragToMoveItZoomTo"),
}: {
  file: File | null;
  onCancel: () => void;
  onDone: (photo: Encoded) => void | Promise<void>;
  maxBytes?: number;
  sizes?: readonly number[];
  title?: string;
  description?: string;
}) {
  const [image, setImage] = React.useState<HTMLImageElement | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [crop, setCrop] = React.useState<CropState>({ zoom: 1, x: 0, y: 0 });
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<string | null>(null);
  const drag = React.useRef<{ id: number; x: number; y: number; start: CropState } | null>(null);

  React.useEffect(() => {
    setImage(null);
    setError(null);
    setCrop({ zoom: 1, x: 0, y: 0 });
    if (!file) return;
    // Its own URL for the preview: loadImage's is released once decoded.
    const url = URL.createObjectURL(file);
    setPreview(url);
    let live = true;
    loadImage(file)
      .then((loaded) => live && setImage(loaded))
      .catch((cause: unknown) => live && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      live = false;
      URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [file]);

  const set = (next: CropState) => {
    if (image) setCrop(clampCrop(image.naturalWidth, image.naturalHeight, VIEWPORT, next));
  };

  const scale = image ? cropScale(image.naturalWidth, image.naturalHeight, VIEWPORT, crop.zoom) : 1;

  const done = async () => {
    if (!image) return;
    setBusy(true);
    setError(null);
    try {
      const { sx, sy, size } = cropSource(image.naturalWidth, image.naturalHeight, VIEWPORT, crop);
      const minSize = sizes[sizes.length - 1] ?? 128;
      const filteredSizes = sizes.filter((s) => s <= Math.max(minSize, Math.round(size)));
      const encoded = await encodeToFit(canvasEncoder(image, { sx, sy, width: size, height: size }), {
        maxBytes,
        sizes: filteredSizes.length > 0 ? filteredSizes : [minSize],
      });
      await onDone(encoded);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="max-w-sm" data-testid="photo-crop">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div
          className="relative mx-auto touch-none select-none overflow-hidden rounded-lg bg-black"
          style={{ width: VIEWPORT, height: VIEWPORT }}
          data-testid="crop-area"
          onPointerDown={(event) => {
            (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: crop };
          }}
          onPointerMove={(event) => {
            const d = drag.current;
            if (!d || d.id !== event.pointerId) return;
            set({ ...d.start, x: d.start.x + event.clientX - d.x, y: d.start.y + event.clientY - d.y });
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={(event) => set({ ...crop, zoom: crop.zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08) })}
        >
          {image && preview && (
            <img
              src={preview}
              alt=""
              draggable={false}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
              style={{
                width: image.naturalWidth * scale,
                height: image.naturalHeight * scale,
                transform: `translate(calc(-50% + ${crop.x}px), calc(-50% + ${crop.y}px))`,
              }}
            />
          )}
          {/* The round window: what others see in lists. */}
          <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" aria-hidden>
            <path d="M0 0H100V100H0Z M50 1A49 49 0 1 0 50 99A49 49 0 1 0 50 1Z" fillRule="evenodd" fill="rgba(0,0,0,0.55)" />
            <circle cx="50" cy="50" r="49" fill="none" stroke="rgba(255,255,255,0.85)" strokeWidth="0.6" />
          </svg>
          {!image && !error && <div className="absolute inset-0 grid place-items-center text-xs text-white/70">{t("photoCrop.opening")}</div>}
        </div>
        <div className="flex items-center gap-3 px-2">
          <Minus className="h-4 w-4 text-muted-foreground" aria-hidden />
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.zoom}
            aria-label={t("photoCrop.zoom")}
            data-testid="crop-zoom"
            onChange={(event) => set({ ...crop, zoom: Number(event.target.value) })}
            className="flex-1 accent-[hsl(var(--up-accent))]"
          />
          <Plus className="h-4 w-4 text-muted-foreground" aria-hidden />
        </div>
        {error && (
          <p className="text-xs text-destructive" role="alert" data-testid="crop-error">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void done()} loading={busy} disabled={!image} data-testid="crop-done">
            {t("common.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A hidden file input and a function that opens it: "pick a picture". */
export function usePicturePicker(onPick: (file: File) => void): { input: React.ReactNode; pick: () => void } {
  const ref = React.useRef<HTMLInputElement>(null);
  const input = (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      className="hidden"
      data-testid="photo-input"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) onPick(file);
      }}
    />
  );
  return { input, pick: () => ref.current?.click() };
}
