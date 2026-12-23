"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Upload } from "lucide-react";
import { dragHasFiles, droppedFiles } from "@/lib/up/media/incoming";

/**
 * Dropping files onto the open chat (up-media MD-2). While files are dragged
 * over the window the chat's pane shows where to drop them, and a live region
 * says so to a screen reader; dropped on the pane they go to `onFiles` (the
 * preview). Dropped anywhere else in Up they do nothing, rather than making
 * the browser leave the app to open the file.
 */
export function useFileDrop({
  enabled,
  pane,
  onFiles,
  label,
}: {
  enabled: boolean;
  /** The element files are dropped on, and the overlay covers. It must be positioned. */
  pane: () => HTMLElement | null;
  onFiles: (files: File[]) => void;
  /** What the drop target says, to the eye and to a screen reader. */
  label: string;
}): { dragging: boolean; overlay: React.ReactNode } {
  const [dragging, setDragging] = React.useState(false);
  const [over, setOver] = React.useState(false);
  const [host, setHost] = React.useState<HTMLElement | null>(null);
  const handlers = React.useRef({ pane, onFiles });
  handlers.current = { pane, onFiles };

  React.useEffect(() => {
    if (!enabled) {
      setDragging(false);
      setOver(false);
      return;
    }
    // dragenter and dragleave fire for every element crossed: count them.
    let depth = 0;
    const inside = (event: DragEvent) => {
      const target = handlers.current.pane();
      return Boolean(target && event.target instanceof Node && target.contains(event.target));
    };
    const stop = () => {
      depth = 0;
      setDragging(false);
      setOver(false);
    };
    const onEnter = (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer)) return;
      depth++;
      setHost(handlers.current.pane());
      setDragging(true);
    };
    const onOver = (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer)) return;
      // Without this the browser would open the file in place of Up.
      event.preventDefault();
      const here = inside(event);
      if (event.dataTransfer) event.dataTransfer.dropEffect = here ? "copy" : "none";
      setOver(here);
    };
    const onLeave = (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) stop();
    };
    const onDrop = (event: DragEvent) => {
      if (!dragHasFiles(event.dataTransfer)) return;
      event.preventDefault();
      const here = inside(event);
      const files = here ? droppedFiles(event.dataTransfer) : [];
      stop();
      if (files.length > 0) handlers.current.onFiles(files);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [enabled]);

  const overlay = (
    <>
      {/* Always in the page, so a screen reader hears the change. */}
      <span className="sr-only" role="status" aria-live="polite" data-testid="drop-announcement">
        {dragging ? label : ""}
      </span>
      {dragging && host
        ? createPortal(
            <div
              className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-up-thread/85 p-4 backdrop-blur-[1px]"
              data-testid="drop-target"
              data-over={over ? "true" : "false"}
              aria-hidden
            >
              <div
                className={`flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
                  over ? "border-up-accent bg-up-accent-soft text-foreground" : "border-muted-foreground/40 bg-up-pane text-muted-foreground"
                }`}
              >
                <Upload className="h-8 w-8" aria-hidden />
                <p className="text-sm font-medium">{label}</p>
              </div>
            </div>,
            host,
          )
        : null}
    </>
  );
  return { dragging, overlay };
}
